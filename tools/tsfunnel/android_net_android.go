//go:build android

package main

import "tailscale.com/net/netmon"

func updateAndroidDefaultRoute(ifName, gw string) {
	if ifName != "" {
		netmon.UpdateLastKnownDefaultRouteInterface(ifName)
	}
	if gw != "" {
		netmon.UpdateLastKnownDefaultGateway(gw)
	}
}
