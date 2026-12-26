// Adapted from imetn/homelab-os @ 3677d934c55d20f2004f4b60a2ed0b8cf5340f35
// (agent/internal/gateway/wan_speed.go).
// Licensed under MITNC-1.0; see LICENSE in this directory.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/showwin/speedtest-go/speedtest"
)

func init() {
	// v1.7.10 installs its own transport at package initialization. Only the
	// isolated speed-test worker should use it, never the default HTTP client.
	if _, ok := http.DefaultClient.Transport.(*speedtest.Speedtest); ok {
		http.DefaultClient.Transport = nil
	}
}

type WANEvent struct {
	Phase   string `json:"phase"`
	Message string `json:"message,omitempty"`
	Error   string `json:"error,omitempty"`
	SpeedSample
	Result *SpeedTestResult `json:"result,omitempty"`
}

type eventWriter struct {
	mu  sync.Mutex
	enc *json.Encoder
}

func (w *eventWriter) encode(v any) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.enc.Encode(v)
}

// RunWANWorker runs the speedtest-go engine in a cancellable helper process.
func RunWANWorker(ctx context.Context, siteJSON string) error {
	var site SpeedTestConfig
	if strings.TrimSpace(siteJSON) != "" {
		if err := json.Unmarshal([]byte(siteJSON), &site); err != nil {
			return err
		}
	}
	// A separate lifetime bound also covers a stuck parent.
	watchdog := time.AfterFunc(65*time.Second, func() { os.Exit(1) })
	defer watchdog.Stop()

	output := &eventWriter{enc: json.NewEncoder(os.Stdout)}
	// Shared by both attempts: a failed first server has used data too.
	meter := &TrafficMeter{}
	if strings.TrimSpace(site.ServerID) == "" {
		return testWANServer(ctx, output, site, meter, true)
	}
	if err := testWANServer(ctx, output, site, meter, false); err == nil {
		return nil
	} else if ctx.Err() != nil {
		return ctx.Err()
	}
	// An entry can still be in the directory while its test server is down.
	if err := output.encode(WANEvent{Phase: "retry", Message: "主节点响应超时，正在优选自动测速节点..."}); err != nil {
		return err
	}
	return testWANServer(ctx, output, site, meter, true)
}

func NewWANClient(connections int, meter *TrafficMeter) *speedtest.Speedtest {
	// A fresh manager per attempt isolates the counters, callbacks and handlers.
	client := &speedtest.Speedtest{Manager: speedtest.NewDataManager()}
	speedtest.WithDoer(&http.Client{Timeout: 15 * time.Second})(client)
	cfg := &speedtest.UserConfig{PingMode: speedtest.HTTP, MaxConnections: connections}
	client.NewUserConfig(cfg)
	cfg.T.DialContext = meter.wrap(cfg.T.DialContext)
	return client
}

func isCampusSpeedServer(s *speedtest.Server) bool {
	if s == nil {
		return false
	}
	text := strings.ToLower(s.Sponsor + " " + s.Name)
	for _, kw := range []string{"university", "college", "school", "campus", "edu", "大学", "学院", "校园"} {
		if strings.Contains(text, kw) {
			return true
		}
	}
	return false
}

// Chinese carriers peer poorly with each other, so a server inside the user's own
// network is the only fair measure of the line. Elsewhere the nearest server is fine.
var cnCarriers = [][]string{
	{"china telecom", "chinanet", "ctcc", "电信"},
	{"china unicom", "cncgroup", "联通"},
	{"china mobile", "cmcc", "移动"},
}

func containsAny(text string, words []string) bool {
	text = strings.ToLower(text)
	return slices.ContainsFunc(words, func(w string) bool {
		w = strings.ToLower(strings.TrimSpace(w))
		return w != "" && strings.Contains(text, w)
	})
}

// SelectFallbackWANServers narrows the public list when the preferred server is not
// usable: own carrier in a preferred region, own carrier, any major carrier for a
// Chinese line, then everything except rate-limited campus servers.
func SelectFallbackWANServers(servers speedtest.Servers, site SpeedTestConfig, isp string) speedtest.Servers {
	var own []string
	for _, words := range cnCarriers {
		if containsAny(isp, words) {
			own = words
		}
	}
	var tiers [5]speedtest.Servers
	for _, s := range servers {
		if s == nil || (s.ID == site.ServerID && site.ServerID != "") {
			continue
		}
		tiers[4] = append(tiers[4], s)
		if isCampusSpeedServer(s) {
			continue
		}
		tiers[3] = append(tiers[3], s)
		text := s.Sponsor + " " + s.Name
		if own == nil {
			continue
		}
		if slices.ContainsFunc(cnCarriers, func(words []string) bool { return containsAny(text, words) }) {
			tiers[2] = append(tiers[2], s)
		}
		if containsAny(text, own) {
			tiers[1] = append(tiers[1], s)
			if containsAny(text, site.PreferredRegions) {
				tiers[0] = append(tiers[0], s)
			}
		}
	}
	for _, tier := range tiers {
		if len(tier) > 0 {
			return tier
		}
	}
	return nil
}

func testWANServer(parent context.Context, output *eventWriter, site SpeedTestConfig, meter *TrafficMeter, auto bool) error {
	if err := parent.Err(); err != nil {
		return err
	}
	client := NewWANClient(0, meter)
	userCtx, cancel := context.WithTimeout(parent, 3*time.Second)
	user, _ := client.FetchUserInfoContext(userCtx)
	cancel()
	if err := parent.Err(); err != nil {
		return err
	}
	isp := ""
	if user != nil {
		isp = user.Isp
	}
	timeout := 8 * time.Second
	if auto {
		timeout = 14 * time.Second
	}
	ctx, cancel := context.WithTimeout(parent, timeout)
	defer cancel()
	var server *speedtest.Server
	if auto {
		servers, err := client.FetchServerListContext(ctx)
		if err != nil {
			return err
		}
		candidates := SelectFallbackWANServers(servers, site, isp)
		targets, err := candidates.FindServer(nil)
		if err != nil {
			return err
		}
		server = targets[0]
	} else {
		var err error
		server, err = client.FetchServerByIDContext(ctx, strings.TrimSpace(site.ServerID))
		if err != nil {
			return err
		}
	}
	if err := server.PingTestContext(ctx, nil); err != nil {
		return err
	}
	label := strings.TrimSpace(server.Name)
	if server.Sponsor != "" {
		label += " / " + server.Sponsor
	}
	_ = output.encode(WANEvent{
		Phase:       "ping",
		Message:     "已连接 " + label + "，准备开始下载测速...",
		SpeedSample: SpeedSample{Ms: server.Latency.Milliseconds()},
	})
	return MeasureWAN(parent, server, isp, meter, output)
}

type byteMark struct {
	t     time.Time
	total int64
}

// WANSpeedSampler computes throughput over a real sliding byte-delta window.
// Anchoring after warmup and averaging over a 1.6s sliding window reports the true wire rate
// smoothly while still honestly reporting 0 Mbps if the transfer genuinely stalls for the window.
func WANSpeedSampler(start time.Time, window, warmup time.Duration, emit func(SpeedSample)) func(time.Time, int64, bool) {
	marks := []byteMark{{t: start, total: 0}}
	lastEmit := start
	warmed := warmup <= 0
	emitted := false
	return func(now time.Time, total int64, final bool) {
		prev := marks[len(marks)-1]
		if total < prev.total || now.Sub(prev.t) < time.Millisecond {
			return
		}
		if !final && now.Sub(lastEmit) < 180*time.Millisecond {
			return
		}
		if !warmed && !final {
			if now.Sub(start) >= warmup {
				// Replace initial (start, 0) anchor with post-SO_SNDBUF-prefill checkpoint
				marks = []byteMark{{t: now, total: total}}
				lastEmit = now
				warmed = true
			}
			return
		}
		if final && emitted && now.Sub(lastEmit) < 25*time.Millisecond && total == prev.total {
			return
		}
		marks = append(marks, byteMark{t: now, total: total})
		// Pick the oldest mark inside the sliding window (or right at its left edge)
		anchor := marks[0]
		if window > 0 {
			cutoff := now.Add(-window)
			keepFrom := 0
			for i := 0; i < len(marks)-1; i++ {
				if !marks[i].t.After(cutoff) {
					anchor = marks[i]
					keepFrom = i
				} else {
					break
				}
			}
			if keepFrom > 0 {
				marks = append([]byteMark(nil), marks[keepFrom:]...)
			}
		}
		dt := now.Sub(anchor.t).Seconds()
		if dt <= 0 {
			return
		}
		delta := total - anchor.total
		if delta < 0 {
			delta = 0
		}
		mbps := round1(float64(delta) * 8 / 1e6 / dt)
		emit(SpeedSample{Ms: now.Sub(start).Milliseconds(), Mbps: mbps})
		lastEmit = now
		emitted = true
	}
}

func MeasureWAN(ctx context.Context, server *speedtest.Server, isp string, meter *TrafficMeter, output *eventWriter) error {
	client := server.Context
	measure := func(phase string, window, warmup time.Duration, total func() int64, register func(func(speedtest.ByteRate)), run func(context.Context) error) error {
		record := WANSpeedSampler(time.Now(), window, warmup, func(point SpeedSample) {
			_ = output.encode(WANEvent{Phase: phase, SpeedSample: point})
		})
		register(func(_ speedtest.ByteRate) { record(time.Now(), total(), false) })
		if err := run(ctx); err != nil {
			return err
		}
		record(time.Now(), total(), true)
		return nil
	}
	if err := measure("down", 400*time.Millisecond, 0, client.GetTotalDownload, client.SetCallbackDownload, server.DownloadTestContext); err != nil {
		return err
	}
	if server.DLSpeed <= 0 {
		return errors.New("download test failed")
	}
	if err := measure("up", 1600*time.Millisecond, 180*time.Millisecond, client.GetTotalUpload, client.SetCallbackUpload, server.UploadTestContext); err != nil {
		return err
	}
	if server.ULSpeed <= 0 {
		return errors.New("upload test failed")
	}
	name := strings.TrimSpace(server.Name)
	if server.Sponsor != "" {
		name += " / " + server.Sponsor
	}
	return output.encode(WANEvent{Phase: "done", Result: &SpeedTestResult{
		HasResult: true,
		Server:    name,
		ISP:       isp,
		DownMbps:  round1(float64(server.DLSpeed) * 8 / 1e6),
		UpMbps:    round1(float64(server.ULSpeed) * 8 / 1e6),
		LatencyMs: round1(float64(server.Latency) / 1e6),
		JitterMs:  round1(float64(server.Jitter) / 1e6),
		DownBytes: meter.Received(),
		UpBytes:   meter.Sent(),
		Timestamp: time.Now().In(cstZone).Format("15:04:05"),
	}})
}
