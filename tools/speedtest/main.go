// HomeOps built-in speedtest helper binary.
// Wraps WAN and Proxy speedtest workers adapted from imetn/homelab-os
// @ 3677d934c55d20f2004f4b60a2ed0b8cf5340f35 (MITNC-1.0, see LICENSE).
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"syscall"
)

func main() {
	var (
		wanWorker   bool
		wanConfig   string
		proxyWorker bool
		showVersion bool
	)
	flag.BoolVar(&wanWorker, "wan-worker", false, "run WAN speedtest worker and stream NDJSON events")
	flag.StringVar(&wanConfig, "wan-config", "", "JSON SpeedTestConfig for --wan-worker (falls back to stdin if empty)")
	flag.BoolVar(&proxyWorker, "proxy-worker", false, "run proxy speedtest worker reading ProxyWorkerConfig JSON from stdin")
	flag.BoolVar(&showVersion, "version", false, "print helper metadata and exit")
	flag.Parse()

	if showVersion {
		_ = json.NewEncoder(os.Stdout).Encode(map[string]any{
			"name":     "homeops-speedtest",
			"upstream": UpstreamRevision,
			"modes":    []string{"wan", "proxy"},
		})
		return
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	switch {
	case wanWorker:
		cfg := wanConfig
		if cfg == "" && flag.NArg() > 0 {
			cfg = flag.Arg(0)
		}
		if cfg == "" {
			if stat, err := os.Stdin.Stat(); err == nil && (stat.Mode()&os.ModeCharDevice) == 0 {
				if raw, err := io.ReadAll(io.LimitReader(os.Stdin, 16*1024)); err == nil {
					cfg = string(raw)
				}
			}
		}
		if err := RunWANWorker(ctx, cfg); err != nil {
			_ = json.NewEncoder(os.Stdout).Encode(WANEvent{Phase: "error", Error: err.Error()})
			fmt.Fprintf(os.Stderr, "wan-worker: %v\n", err)
			os.Exit(1)
		}
	case proxyWorker:
		if err := RunProxyWorker(ctx); err != nil {
			_ = json.NewEncoder(os.Stdout).Encode(ProxyEvent{Phase: "error", Error: err.Error()})
			fmt.Fprintf(os.Stderr, "proxy-worker: %v\n", err)
			os.Exit(1)
		}
	default:
		fmt.Fprintln(os.Stderr, "usage: homeops-speedtest [--version | --wan-worker [--wan-config JSON] | --proxy-worker]")
		os.Exit(2)
	}
}
