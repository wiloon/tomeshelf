package scripts

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

func browserFixture(t *testing.T) *ciFixture {
	f := newCIFixture(t)
	copyBrowserLaunchers(t, f)
	f.git("add", "-A")
	f.git("commit", "-m", "launchers")
	f.git("branch", "-f", "main", "HEAD")
	f.commit("web/e2e/server.ts", "internal/example.go")
	return f
}

func copyBrowserLaunchers(t *testing.T, f *ciFixture) {
	t.Helper()
	for _, name := range []string{"Taskfile.yml", "scripts/ci-changed.sh", "web/package.json", "scripts/browser-run.sh", "scripts/browserlock/main.go", "scripts/e2e.sh"} {
		b, err := os.ReadFile(filepath.Join("..", name))
		if err != nil {
			t.Fatal(err)
		}
		if name == "web/package.json" {
			var manifest map[string]json.RawMessage
			if err := json.Unmarshal(b, &manifest); err != nil {
				t.Fatal(err)
			}
			delete(manifest, "dependencies")
			delete(manifest, "devDependencies")
			b, err = json.Marshal(manifest)
			if err != nil {
				t.Fatal(err)
			}
		}
		write(t, filepath.Join(f.root, name), string(b))
	}
}

func executable(t *testing.T, path, body string) {
	t.Helper()
	write(t, path, "#!/bin/sh\nset -eu\n"+body)
	if err := os.Chmod(path, 0755); err != nil {
		t.Fatal(err)
	}
}

func TestBrowserLaunchOverlap(t *testing.T) {
	for _, args := range [][]string{{"task", "e2e", "--", "reader.spec.ts"}, {"task", "e2e:enx", "--", "--grep", "smoke"}, {"task", "ci:changed", "BASE=main"}, {"pnpm", "run", "e2e", "--config", "playwright.enx.config.ts"}} {
		t.Run(strings.Join(args, " "), func(t *testing.T) {
			f := browserFixture(t)
			pnpm, err := exec.LookPath("pnpm")
			if err != nil {
				t.Fatal(err)
			}
			t.Setenv("REAL_PNPM", pnpm)
			t.Setenv("npm_config_verify_deps_before_run", "false")
			goBin, err := exec.LookPath("go")
			if err != nil {
				t.Fatal(err)
			}
			t.Setenv("REAL_GO", goBin)
			bin := t.TempDir()
			t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
			t.Setenv("BROWSER_FIXTURE", f.root)
			executable(t, filepath.Join(bin, "go"), `if [ "$1" = build ] && [ "$3" != bin/tomeshelf ]; then exec "$REAL_GO" "$@"; fi
if [ "$1" = build ]; then test ! -f "$BROWSER_FIXTURE/active" || touch "$BROWSER_FIXTURE/collision"; fi
`)
			executable(t, filepath.Join(bin, "pnpm"), `if [ "$1" = install ]; then exit 0; fi
if [ "$2" = build ]; then
  test ! -f "$BROWSER_FIXTURE/active" || touch "$BROWSER_FIXTURE/collision"
  exit 0
fi
if [ "$2" != e2e ]; then exit 0; fi
exec "$REAL_PNPM" "$@"
`)
			executable(t, filepath.Join(f.root, "web/node_modules/.bin/playwright"), `if [ -f "$BROWSER_FIXTURE/active" ]; then
 touch "$BROWSER_FIXTURE/collision"
 exit 9
fi
if [ "${HOLD:-}" = 1 ]; then
 touch "$BROWSER_FIXTURE/active"
 trap 'rm -f "$BROWSER_FIXTURE/active"; exit 130' INT TERM
 while [ ! -f "$BROWSER_FIXTURE/release" ]; do sleep 0.02; done
 rm "$BROWSER_FIXTURE/active"
fi
printf '%s\n' "$@" > "$BROWSER_FIXTURE/args"
exit "${BROWSER_EXIT:-0}"
`)
			ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
			defer cancel()
			launch := func(args []string, hold bool) *exec.Cmd {
				cmd := exec.CommandContext(ctx, args[0], args[1:]...)
				cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
				cmd.Dir = f.root
				if args[0] == "pnpm" {
					cmd.Dir = filepath.Join(f.root, "web")
				}
				cmd.Env = withoutSelectorEnv()
				if hold {
					cmd.Env = append(cmd.Env, "HOLD=1")
				}
				return cmd
			}
			firstArgs := []string{"pnpm", "run", "e2e"}
			if args[1] == "e2e:enx" {
				firstArgs = []string{"task", "e2e"}
			}
			first := launch(firstArgs, true)
			first.Stdout, first.Stderr = os.Stdout, os.Stderr
			if err := first.Start(); err != nil {
				t.Fatal(err)
			}
			defer func() {
				if first.ProcessState == nil {
					write(t, filepath.Join(f.root, "release"), "")
					_ = first.Wait()
				}
			}()
			waitForFile(t, filepath.Join(f.root, "active"))
			second := launch(args, false)
			log := filepath.Join(f.root, "second.log")
			output, err := os.Create(log)
			if err != nil {
				t.Fatal(err)
			}
			defer output.Close()
			second.Stdout = output
			second.Stderr = output
			if err := second.Start(); err != nil {
				t.Fatal(err)
			}
			defer func() {
				if second.ProcessState == nil {
					_ = syscall.Kill(-second.Process.Pid, syscall.SIGTERM)
					_ = second.Wait()
				}
			}()
			waiting := false
			deadline := time.Now().Add(20 * time.Second)
			for time.Now().Before(deadline) {
				if _, err := os.Stat(filepath.Join(f.root, "collision")); err == nil {
					t.Fatal("overlapping launch touched shared resources")
				}
				b, _ := os.ReadFile(log)
				if strings.Contains(string(b), "waiting for browser lock") {
					waiting = true
					break
				}
				time.Sleep(20 * time.Millisecond)
			}
			if !waiting {
				b, _ := os.ReadFile(log)
				t.Fatalf("second never waited: %s", b)
			}
			// A separate worktree can launch while both commands are blocked.
			other := t.TempDir()
			f.git("worktree", "add", "--detach", other, "HEAD")
			fake, err := os.ReadFile(filepath.Join(f.root, "web/node_modules/.bin/playwright"))
			if err != nil {
				t.Fatal(err)
			}
			otherPath := filepath.Join(other, "web/node_modules/.bin/playwright")
			write(t, otherPath, string(fake))
			if err := os.Chmod(otherPath, 0755); err != nil {
				t.Fatal(err)
			}
			independent := launch([]string{"pnpm", "run", "e2e"}, false)
			independent.Dir = filepath.Join(other, "web")
			independent.Env = append(independent.Env, "BROWSER_FIXTURE="+other)
			if b, err := independent.CombinedOutput(); err != nil {
				t.Fatalf("independent launch: %v %s", err, b)
			}
			// Exercise both normal release and interruption through the public launchers.
			if args[1] == "e2e" {
				write(t, filepath.Join(f.root, "release"), "")
				if err := first.Wait(); err != nil {
					t.Fatal(err)
				}
			} else {
				if err := syscall.Kill(-first.Process.Pid, syscall.SIGTERM); err != nil {
					t.Fatal(err)
				}
				if err := first.Wait(); err == nil {
					t.Fatal("interrupted launch succeeded")
				}
			}
			if err := second.Wait(); err != nil {
				b, _ := os.ReadFile(log)
				t.Fatalf("second launch: %v\n%s", err, b)
			}
			if _, err := os.Stat(filepath.Join(f.root, "collision")); err == nil {
				t.Fatal("overlapping launch touched shared resources")
			}
			got := recorded(t, filepath.Join(f.root, "args"))
			want := "test"
			switch args[1] {
			case "e2e":
				want += "\nreader.spec.ts"
			case "e2e:enx":
				want += "\n--config\nplaywright.enx.config.ts\n--grep\nsmoke"
			case "ci:changed": // server helper selects all specs
			case "run":
				want += "\n--config\nplaywright.enx.config.ts"
			}
			if strings.Join(got, "\n") != want {
				t.Fatalf("args = %q, want %q", got, want)
			}
			failing := launch([]string{"pnpm", "run", "e2e"}, false)
			failing.Env = append(failing.Env, "BROWSER_EXIT=7")
			if b, err := failing.CombinedOutput(); err == nil {
				t.Fatalf("nonzero browser exit was lost: %s", b)
			}
			if b, err := launch([]string{"pnpm", "run", "e2e"}, false).CombinedOutput(); err != nil {
				t.Fatalf("launch after failure: %v %s", err, b)
			}
		})
	}
}

func waitForFile(t *testing.T, path string) {
	t.Helper()
	for deadline := time.Now().Add(20 * time.Second); time.Now().Before(deadline); {
		if _, err := os.Stat(path); err == nil {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", path)
}
