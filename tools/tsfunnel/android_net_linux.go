//go:build android || linux

package main

import (
	"errors"
	"os"
	"runtime"
	"strings"

	_ "tailscale.com/feature/androidbin"
	"tailscale.com/net/netmon"
)

func onAndroidRuntime() bool {
	if runtime.GOOS == "android" {
		return true
	}
	if os.Getenv("ANDROID_ROOT") != "" || os.Getenv("ANDROID_DATA") != "" {
		return true
	}
	_, err := os.Stat("/dev/__properties__")
	return err == nil || errors.Is(err, os.ErrPermission)
}

func configureAndroidNetmon() {
	if !onAndroidRuntime() {
		return
	}
	rawIfaces := strings.TrimSpace(os.Getenv("LOCALMCP_ANDROID_INTERFACES_JSON"))
	defaultIf := strings.TrimSpace(os.Getenv("LOCALMCP_ANDROID_DEFAULT_ROUTE_IF"))
	defaultGW := strings.TrimSpace(os.Getenv("LOCALMCP_ANDROID_DEFAULT_GATEWAY"))

	updateAndroidDefaultRoute(defaultIf, defaultGW)

	// RegisterInterfaceGetter completely bypasses Go stdlib net.Interfaces()
	// (NETLINK_ROUTE), which Android API 30+ SELinux denies for app UIDs.
	netmon.RegisterInterfaceGetter(func() ([]netmon.Interface, error) {
		ifaces, inferredIf := selectAndroidInterfaces(rawIfaces, probeOutboundIP)
		if inferredIf == "android" {
			updateAndroidDefaultRoute("android", "")
		} else if inferredIf != "" && defaultIf == "" {
			updateAndroidDefaultRoute(inferredIf, "")
		}
		return ifaces, nil
	})
}
