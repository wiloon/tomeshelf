package scripts

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

var baseSpecs = []string{
	"account", "card-menu", "contract", "covers", "delete", "first-run", "fonts",
	"import", "library", "page-numbers", "pages", "position", "reader",
	"reading-mark", "settings", "shell",
}

// ciFixture is a throwaway repo with branch main (the base) and the
// checked-out branch topic (HEAD).
type ciFixture struct {
	t    *testing.T
	root string
}

func newCIFixture(t *testing.T) *ciFixture {
	t.Helper()
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_AUTHOR_NAME", "Test")
	t.Setenv("GIT_AUTHOR_EMAIL", "test@example.invalid")
	t.Setenv("GIT_COMMITTER_NAME", "Test")
	t.Setenv("GIT_COMMITTER_EMAIL", "test@example.invalid")
	f := &ciFixture{t: t, root: t.TempDir()}
	f.git("init", "-b", "main")
	for _, s := range baseSpecs {
		write(t, filepath.Join(f.root, "web/e2e", s+".spec.ts"), "// "+s+"\n")
	}
	write(t, filepath.Join(f.root, "web/e2e/server.ts"), "// helper\n")
	write(t, filepath.Join(f.root, "README.md"), "base\n")
	f.git("add", "-A")
	f.git("commit", "-m", "base")
	f.git("checkout", "-b", "topic")
	return f
}

func (f *ciFixture) git(args ...string) string {
	f.t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = f.root
	out, err := cmd.CombinedOutput()
	if err != nil {
		f.t.Fatalf("git %v: %v\n%s", args, err, out)
	}
	return string(out)
}

// commit writes the given paths, removing each path that starts with "-".
func (f *ciFixture) commit(paths ...string) {
	f.t.Helper()
	for _, p := range paths {
		if strings.HasPrefix(p, "-") {
			f.git("rm", "-q", p[1:])
			continue
		}
		write(f.t, filepath.Join(f.root, p), "changed "+p+"\n")
	}
	f.git("add", "-A")
	f.git("commit", "--allow-empty", "-m", "topic")
}

func selectorPath(t *testing.T) string {
	t.Helper()
	p, err := filepath.Abs("ci-changed.sh")
	if err != nil {
		t.Fatal(err)
	}
	return p
}

func (f *ciFixture) run(extraEnv ...string) (string, error) {
	f.t.Helper()
	cmd := exec.Command("bash", selectorPath(f.t))
	cmd.Dir = f.root
	cmd.Env = append(os.Environ(), extraEnv...)
	out, err := cmd.CombinedOutput()
	return string(out), err
}

func specs(names ...string) []string {
	var out []string
	for _, n := range names {
		out = append(out, "spec: e2e/"+n+".spec.ts")
	}
	return out
}

func cat(parts ...[]string) []string {
	var out []string
	for _, p := range parts {
		out = append(out, p...)
	}
	return out
}

var (
	webChecks = []string{"check: lint", "check: typecheck", "check: test:web"}
	goChecks  = []string{"check: build:web", "check: test:go"}
	fullCI    = []string{"check: ci"}
	allSpecs  = []string{"spec: all"}
)

func TestSelection(t *testing.T) {
	cases := []struct {
		name  string
		paths []string
		want  []string
	}{
		{"docs only", []string{"README.md", "docs/agents/x.md", "deploy/a.yaml", "LICENSE", "renovate.json"}, []string{"no checks needed"}},
		{"go only", []string{"internal/store/x.go"}, goChecks},
		{"go support paths", []string{"cmd/a/b.txt", "scripts/x.sh", "testdata/a", "sqlc.yaml"}, goChecks},
		{"font", []string{"web/public/fonts/a.woff2"}, cat(webChecks, goChecks, allSpecs)},
		{"vitest test", []string{"web/src/reader.test.tsx"}, webChecks},
		{"test setup", []string{"web/src/test-setup.ts"}, webChecks},
		{"reader", []string{"web/src/reader.tsx"}, cat(webChecks, specs("contract", "reader"))},
		{"index.css", []string{"web/src/index.css"}, cat(webChecks, allSpecs)},
		{"pages controller", []string{"web/src/pages-controller.ts"}, cat(webChecks, specs("contract", "pages"))},
		{"spread", []string{"web/src/spread-layout.ts"}, cat(webChecks, specs("pages"))},
		{"navigator", []string{"web/src/navigator.ts"}, cat(webChecks, specs("contract"))},
		{"position.ts", []string{"web/src/position.ts"}, cat(webChecks, specs("contract", "position", "reading-mark"))},
		{"position queue", []string{"web/src/position-queue.tsx"}, cat(webChecks, specs("position", "reading-mark"))},
		{"settings", []string{"web/src/settings.tsx"}, cat(webChecks, specs("fonts", "settings"))},
		{"web only non-ui", []string{"web/.gitignore"}, webChecks},
		{"one spec", []string{"web/e2e/reader.spec.ts"}, cat([]string{"check: lint", "check: typecheck"}, specs("reader"))},
		{"e2e helper", []string{"web/e2e/server.ts"}, cat([]string{"check: lint", "check: typecheck"}, allSpecs)},
		{"removed spec", []string{"-web/e2e/shell.spec.ts"}, cat([]string{"check: lint", "check: typecheck"}, allSpecs)},
		{"workflow", []string{".github/workflows/ci.yml"}, []string{"check: actionlint"}},
		{"taskfile", []string{"Taskfile.yml"}, fullCI},
		{"lockfile", []string{"web/pnpm-lock.yaml"}, fullCI},
		{"github scripts", []string{".github/scripts/x.sh"}, fullCI},
		{"unmatched", []string{".gitignore"}, fullCI},
		{"full plus ui", []string{"Taskfile.yml", "web/src/reader.tsx"}, cat(fullCI, specs("contract", "reader"))},
		{"mixed go and web", []string{"internal/a.go", "web/src/shell.tsx"}, cat(webChecks, goChecks, specs("shell"))},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			f := newCIFixture(t)
			f.commit(c.paths...)
			out, err := f.run("BASE=main", "DRY_RUN=1")
			if err != nil {
				t.Fatalf("selector failed: %v\n%s", err, out)
			}
			got := strings.Split(strings.TrimSpace(out), "\n")
			if !reflect.DeepEqual(got, c.want) {
				t.Errorf("selection = %q, want %q", got, c.want)
			}
		})
	}
}

func TestDefaultBaseIsOriginMain(t *testing.T) {
	f := newCIFixture(t)
	f.git("update-ref", "refs/remotes/origin/main", "main")
	f.commit("web/src/reader.tsx")
	explicit, err := f.run("BASE=origin/main", "DRY_RUN=1")
	if err != nil {
		t.Fatal(err)
	}
	// Drop BASE from the environment so the default applies.
	cmd := exec.Command("bash", selectorPath(t))
	cmd.Dir = f.root
	cmd.Env = append(os.Environ(), "DRY_RUN=1", "BASE=")
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatal(err)
	}
	if string(out) != explicit {
		t.Errorf("default selection %q differs from explicit %q", out, explicit)
	}
}

func TestInvalidBaseFails(t *testing.T) {
	f := newCIFixture(t)
	f.commit("README.md")
	out, err := f.run("BASE=no-such-ref", "DRY_RUN=1")
	if err == nil {
		t.Fatalf("expected nonzero exit, got output %q", out)
	}
}

// fakeTask puts a recording stand-in for task first on PATH and returns the
// path of its log.
func fakeTask(t *testing.T) (binDir, log string) {
	t.Helper()
	binDir = t.TempDir()
	log = filepath.Join(t.TempDir(), "calls.log")
	script := "#!/bin/sh\necho \"$*\" >> \"" + log + "\"\n"
	write(t, filepath.Join(binDir, "task"), script)
	if err := os.Chmod(filepath.Join(binDir, "task"), 0o755); err != nil {
		t.Fatal(err)
	}
	return binDir, log
}

func recorded(t *testing.T, log string) []string {
	t.Helper()
	b, err := os.ReadFile(log)
	if err != nil {
		t.Fatal(err)
	}
	return strings.Split(strings.TrimSpace(string(b)), "\n")
}

func TestRunsChecksInOrder(t *testing.T) {
	cases := []struct {
		name  string
		paths []string
		want  []string
	}{
		{"go only builds web first", []string{"internal/a.go"}, []string{"build:web", "test:go"}},
		{"spec args forwarded", []string{"web/src/reader.tsx"}, []string{
			"lint", "typecheck", "test:web", "e2e -- e2e/contract.spec.ts e2e/reader.spec.ts",
		}},
		{"all specs", []string{"web/e2e/server.ts"}, []string{"lint", "typecheck", "e2e"}},
		{"full ci then specs", []string{"Taskfile.yml", "web/src/shell.tsx"}, []string{"ci", "e2e -- e2e/shell.spec.ts"}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			f := newCIFixture(t)
			f.commit(c.paths...)
			bin, log := fakeTask(t)
			out, err := f.run("BASE=main", "PATH="+bin+string(os.PathListSeparator)+os.Getenv("PATH"))
			if err != nil {
				t.Fatalf("selector failed: %v\n%s", err, out)
			}
			if got := recorded(t, log); !reflect.DeepEqual(got, c.want) {
				t.Errorf("task calls = %q, want %q", got, c.want)
			}
		})
	}
}

func TestDryRunRunsNothing(t *testing.T) {
	f := newCIFixture(t)
	f.commit("internal/a.go")
	bin, log := fakeTask(t)
	if out, err := f.run("BASE=main", "DRY_RUN=1", "PATH="+bin+string(os.PathListSeparator)+os.Getenv("PATH")); err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
	if _, err := os.Stat(log); err == nil {
		t.Error("dry run invoked task")
	}
}

// The public Task target must forward BASE and DRY_RUN to the selector.
func TestTaskTargetForwardsBaseAndDryRun(t *testing.T) {
	if _, err := exec.LookPath("task"); err != nil {
		t.Skip("task is not installed")
	}
	f := newCIFixture(t)
	for _, name := range []string{"Taskfile.yml", "scripts/ci-changed.sh"} {
		b, err := os.ReadFile(filepath.Join("..", name))
		if err != nil {
			t.Fatal(err)
		}
		write(t, filepath.Join(f.root, name), string(b))
	}
	f.git("add", "-A")
	f.git("commit", "-m", "taskfile")
	f.git("branch", "-f", "main", "HEAD")
	f.commit("web/src/reader.tsx")
	// Exercise Task's colored command log even when CI captures its output.
	t.Setenv("NO_COLOR", "")
	t.Setenv("FORCE_COLOR", "1")
	cmd := exec.Command("task", "ci:changed", "BASE=main", "DRY_RUN=1")
	cmd.Dir = f.root
	// Remove inherited BASE and DRY_RUN so only the CLI assignments are
	// under test; Task must forward them itself.
	for _, kv := range os.Environ() {
		if !strings.HasPrefix(kv, "BASE=") && !strings.HasPrefix(kv, "DRY_RUN=") {
			cmd.Env = append(cmd.Env, kv)
		}
	}
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("task ci:changed: %v\nstdout:\n%s\nstderr:\n%s", err, out, stderr.String())
	}
	want := cat(webChecks, specs("contract", "reader"))
	got := strings.Split(strings.TrimSuffix(string(out), "\n"), "\n")
	if !reflect.DeepEqual(got, want) {
		t.Errorf("selection = %q, want %q", got, want)
	}
}
