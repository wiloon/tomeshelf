// browserlock runs a command under a worktree-local advisory lock.
package main

import (
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"
)

func main() {
	// The launcher builds a private executable so concurrent starts never replace it.
	if err := os.Remove(os.Args[0]); err != nil {
		fail(err)
	}
	_ = os.Remove(filepath.Dir(os.Args[0]))
	os.Exit(run(os.Args[1], os.Args[2:]))
}

func fail(err error) {
	fmt.Fprintln(os.Stderr, "browser lock:", err)
	os.Exit(1)
}

func run(root string, args []string) int {
	signals := make(chan os.Signal, 2)
	signal.Notify(signals, os.Interrupt, syscall.SIGTERM)
	defer signal.Stop(signals)
	dir := filepath.Join(root, ".task")
	if err := os.MkdirAll(dir, 0755); err != nil {
		fail(err)
	}
	lock, err := os.OpenFile(filepath.Join(dir, "browser.lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		fail(err)
	}
	defer lock.Close()
	// Keep the inode in place after release: waiters may already have opened it.
	waiting := false
	for {
		err = syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
		if err == nil {
			break
		}
		if err != syscall.EWOULDBLOCK && err != syscall.EAGAIN && err != syscall.EINTR {
			fail(err)
		}
		if !waiting {
			fmt.Fprintln(os.Stderr, "waiting for browser lock")
			waiting = true
		}
		select {
		case s := <-signals:
			return 128 + int(s.(syscall.Signal))
		case <-time.After(50 * time.Millisecond):
		}
	}
	cmd := exec.Command(args[0], args[1:]...)
	cmd.Env = append(os.Environ(), "TOMESHELF_BROWSER_LOCK="+root)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	if err := cmd.Start(); err != nil {
		fail(err)
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	select {
	case err := <-done:
		if err == nil {
			return 0
		}
		if exit, ok := err.(*exec.ExitError); ok {
			if status := exit.Sys().(syscall.WaitStatus); status.Signaled() {
				return 128 + int(status.Signal())
			}
			return exit.ExitCode()
		}
		fail(err)
	case s := <-signals:
		// Forward cancellation to the entire command tree before releasing the lock.
		_ = syscall.Kill(-cmd.Process.Pid, s.(syscall.Signal))
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
			<-done
		}
		_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		return 128 + int(s.(syscall.Signal))
	}
	return 1
}
