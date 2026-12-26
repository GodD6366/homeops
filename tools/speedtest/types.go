// Adapted from imetn/homelab-os @ 3677d934c55d20f2004f4b60a2ed0b8cf5340f35
// (agent/internal/model/telemetry.go, agent/internal/config/site_proxy.go).
// Licensed under MITNC-1.0; see LICENSE in this directory.
package main

import (
	"math"
	"time"
)

const UpstreamRevision = "imetn/homelab-os@3677d934c55d20f2004f4b60a2ed0b8cf5340f35"

var cstZone = time.FixedZone("CST", 8*3600)

func round1(v float64) float64 {
	return math.Round(v*10) / 10
}

// SpeedTestConfig tunes WAN server selection.
type SpeedTestConfig struct {
	ServerID         string   `json:"serverId,omitempty"`
	PreferredRegions []string `json:"preferredRegions,omitempty"`
}

// SpeedSample represents one throughput sample point along a run timeline.
type SpeedSample struct {
	Ms   int64   `json:"ms"`
	Mbps float64 `json:"mbps"`
}

// SpeedSamples is an ordered sequence of SpeedSample points.
type SpeedSamples []SpeedSample

// SpeedTestResult is the final WAN speedtest summary emitted on phase="done".
type SpeedTestResult struct {
	HasResult bool    `json:"hasResult"`
	DownMbps  float64 `json:"downMbps"`
	UpMbps    float64 `json:"upMbps"`
	LatencyMs float64 `json:"latencyMs"`
	JitterMs  float64 `json:"jitterMs"`
	DownBytes int64   `json:"downBytes,omitempty"`
	UpBytes   int64   `json:"upBytes,omitempty"`
	Server    string  `json:"server"`
	ISP       string  `json:"isp"`
	Timestamp string  `json:"timestamp"`
}
