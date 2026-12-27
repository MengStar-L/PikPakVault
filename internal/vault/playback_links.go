package vault

import (
	"context"
	"errors"
	"net/url"
	"strconv"
	"sync"
	"time"

	"pikpakvault/internal/pikpak"
)

// Only in-memory playback metadata is shared. Each request still checks the
// current binding, account, and local file. Never cache a playback position.
type playbackKey struct {
	account, node, remote, state string
	revision, checked            int64
	client                       *pikpak.Client
}
type playbackEntry struct {
	ready chan struct{}
	file  pikpak.File
	err   error
	until time.Time
}
type playbackLinks struct {
	mu      sync.Mutex
	entries map[playbackKey]*playbackEntry
}

func (c *playbackLinks) clear() {
	c.mu.Lock()
	c.entries = nil
	c.mu.Unlock()
}

// Use a short upper bound even when a URL does not advertise a lifetime.
func playbackExpiry(f pikpak.File, at time.Time) time.Time {
	until := at.Add(90 * time.Second)
	shorten := func(value string) {
		if value == "" {
			return
		}
		deadline, err := time.Parse(time.RFC3339, value)
		if seconds, e := strconv.ParseInt(value, 10, 64); e == nil {
			if seconds > 1e12 {
				deadline = time.UnixMilli(seconds)
			} else {
				deadline = time.Unix(seconds, 0)
			}
		} else if err != nil {
			return
		}
		if safe := deadline.Add(-20 * time.Second); safe.Before(until) {
			until = safe
		}
	}
	check := func(raw string) {
		u, err := url.Parse(raw)
		if err != nil {
			return
		}
		q := u.Query()
		for _, key := range []string{"Expires", "expires", "expire", "exp"} {
			shorten(q.Get(key))
		}
	}
	check(f.WebContentLink)
	if link, ok := f.Links["application/octet-stream"]; ok {
		shorten(link.Expire)
		check(link.URL)
	}
	hasLink := mediaURL(f, "") != ""
	for _, media := range f.Medias {
		if media.Link.URL == "" {
			continue
		}
		hasLink = true
		shorten(media.Link.Expire)
		check(media.Link.URL)
	}
	if !hasLink {
		return time.Time{}
	}
	return until
}

func (c *playbackLinks) get(ctx context.Context, key playbackKey, force bool, fetch func() (pikpak.File, error)) (pikpak.File, error) {
	for {
		c.mu.Lock()
		existing := c.entries[key]
		if existing != nil && existing.ready != nil {
			ready := existing.ready
			c.mu.Unlock()
			select {
			case <-ctx.Done():
				return pikpak.File{}, ctx.Err()
			case <-ready:
				// Only retry if the first caller left before the lookup finished.
				// Otherwise all waiters share its result, even an uncacheable one.
				if errors.Is(existing.err, context.Canceled) || errors.Is(existing.err, context.DeadlineExceeded) {
					force = false
					continue
				}
				return existing.file, existing.err
			}
		}
		now := time.Now()
		if !force && existing != nil && now.Before(existing.until) {
			f := existing.file
			c.mu.Unlock()
			return f, nil
		}
		if c.entries == nil {
			c.entries = make(map[playbackKey]*playbackEntry)
		}
		var oldest playbackKey
		var first time.Time
		for k, entry := range c.entries {
			if entry.ready != nil {
				continue
			}
			if !now.Before(entry.until) {
				delete(c.entries, k)
				continue
			}
			if first.IsZero() || entry.until.Before(first) {
				first = entry.until
				oldest = k
			}
		}
		if len(c.entries) >= 64 && !first.IsZero() {
			delete(c.entries, oldest)
		}
		entry := &playbackEntry{ready: make(chan struct{})}
		c.entries[key] = entry
		c.mu.Unlock()
		file, err := fetch()
		c.mu.Lock()
		entry.file, entry.err = file, err
		if err == nil {
			entry.until = playbackExpiry(file, time.Now())
		}
		close(entry.ready)
		entry.ready = nil
		if c.entries[key] == entry && (err != nil || !time.Now().Before(entry.until) || len(c.entries) > 64) {
			delete(c.entries, key)
		}
		c.mu.Unlock()
		return file, err
	}
}

func (a *App) playbackFile(ctx context.Context, account, id string, force bool) (Node, pikpak.File, error) {
	n, e := a.Store.Node(id, account)
	if e != nil {
		return n, pikpak.File{}, e
	}
	if n.Trashed || n.Kind != "file" {
		return n, pikpak.File{}, fail(404, "文件已不可用")
	}
	if n.RemoteID == "" {
		return n, pikpak.File{}, fail(409, "请先恢复此文件")
	}
	if !a.accountJobAllowed(account, "scan") {
		return n, pikpak.File{}, a.accountFailure(account)
	}
	client, e := a.client(account)
	if e != nil {
		return n, pikpak.File{}, e
	}
	real, _ := client.(*pikpak.Client)
	key := playbackKey{account, id, n.RemoteID, n.State, n.Revision, n.Checked, real}
	f, e := a.playback.get(ctx, key, force, func() (pikpak.File, error) {
		remote, err := client.Get(ctx, n.RemoteID)
		if err != nil {
			return pikpak.File{}, err
		}
		if remote.Trashed || remote.ID != n.RemoteID || !compatible(n, remote) {
			return pikpak.File{}, fail(409, "云端文件已移除或内容发生变化")
		}
		return remote, nil
	})
	if e != nil {
		return n, f, e
	}
	// A slow lookup may finish after an account switch, rebind, or deletion.
	current, err := a.currentClientAccount(account, client)
	if err != nil || !accountStatusAllows(current.Status, "scan") || account != a.active() {
		return n, pikpak.File{}, fail(409, "账号已变化，请重新打开文件")
	}
	latest, e := a.Store.Node(id, account)
	if e != nil {
		return n, pikpak.File{}, e
	}
	active, err := localNodeActive(a.Store.DB, id)
	if err != nil {
		return n, pikpak.File{}, err
	}
	if !active || latest.Trashed || latest.RemoteID != n.RemoteID || latest.State != n.State || latest.Checked != n.Checked || latest.Revision != n.Revision || !compatible(latest, f) {
		return n, pikpak.File{}, fail(409, "文件已变化，请刷新后重试")
	}
	return latest, f, nil
}
