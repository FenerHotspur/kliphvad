//go:build !windows

package main

import "os/exec"

func hide(c *exec.Cmd) *exec.Cmd { return c }
func memMB() int64             { return 8000 }
