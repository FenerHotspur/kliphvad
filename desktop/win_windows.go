package main

import (
	"os/exec"
	"syscall"
	"unsafe"
)

func hide(c *exec.Cmd) *exec.Cmd {
	c.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000}
	return c
}

type memStatus struct {
	Length, MemoryLoad                                            uint32
	TotalPhys, AvailPhys, TotalPageFile, AvailPageFile, TotalVirt uint64
	AvailVirt, AvailExtendedVirtual                               uint64
}

func memMB() int64 {
	k := syscall.NewLazyDLL("kernel32.dll").NewProc("GlobalMemoryStatusEx")
	var m memStatus
	m.Length = uint32(unsafe.Sizeof(m))
	if r, _, _ := k.Call(uintptr(unsafe.Pointer(&m))); r == 0 {
		return 8000
	}
	return int64(m.TotalPhys / 1048576)
}
