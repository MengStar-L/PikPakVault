package vault

import (
	"context"
	"crypto/sha256"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"sync"
	"time"
)

// Coalesce requests for the same file or title only. A slow network request
// must not hold up an unrelated cover. Entries live only while in use.
type cacheLocks struct{ active sync.Map }

func (l *cacheLocks) acquire(ctx context.Context, key string) (func(), error) {
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		done := make(chan struct{})
		other, busy := l.active.LoadOrStore(key, done)
		if !busy {
			return func() {
				l.active.Delete(key)
				close(done)
			}, nil
		}
		select {
		case <-other.(chan struct{}):
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
}

// Only cache small image responses. Video payloads and expiring CDN URLs never
// enter this directory or the backup database.
type thumbnailCache struct {
	locks  cacheLocks
	prune  sync.Mutex
	writes int
}

func (a *App) coverFile(n Node) string {
	identity := "node:" + n.ID
	if len(n.Hash) >= 32 {
		identity = "hash:" + n.Hash
	}
	key := tokenHash(jsonText([]any{a.Store.Get("instance"), identity, n.Size}))
	return filepath.Join(a.Store.Dir, "cover-cache", key+".img")
}
func imageType(b []byte) string {
	switch ct := http.DetectContentType(b); ct {
	case "image/jpeg", "image/png", "image/gif", "image/webp":
		return ct
	}
	return ""
}
func usableCover(stat os.FileInfo) bool {
	return stat.Mode().IsRegular() && stat.Size() > 0 && stat.Size() <= 5<<20 && time.Since(stat.ModTime()) <= 30*24*time.Hour
}
func readCover(file string) ([]byte, string) {
	f, err := os.Open(file)
	if err != nil {
		return nil, ""
	}
	defer f.Close()
	stat, err := f.Stat()
	if err != nil || !usableCover(stat) {
		return nil, ""
	}
	b, e := io.ReadAll(io.LimitReader(f, 5<<20))
	if e != nil {
		return nil, ""
	}
	return b, imageType(b)
}
func (c *thumbnailCache) save(file string, b []byte) {
	if imageType(b) == "" {
		return
	}
	dir := filepath.Dir(file)
	if os.MkdirAll(dir, 0700) != nil {
		return
	}
	f, e := os.CreateTemp(dir, "cover-*.tmp")
	if e != nil {
		return
	}
	defer os.Remove(f.Name())
	_, e = f.Write(b)
	if f.Close() != nil || e != nil || os.Rename(f.Name(), file) != nil {
		return
	}
	c.prune.Lock()
	defer c.prune.Unlock()
	c.writes++
	if c.writes%32 != 1 {
		return
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	var files []os.FileInfo
	for _, item := range entries {
		if len(item.Name()) != 68 || filepath.Ext(item.Name()) != ".img" {
			continue
		}
		if info, err := item.Info(); err == nil && info.Mode().IsRegular() {
			files = append(files, info)
		}
	}
	sort.Slice(files, func(i, j int) bool { return files[i].ModTime().After(files[j].ModTime()) })
	var bytes int64
	for _, info := range files {
		bytes += info.Size()
		if bytes > 256<<20 || time.Since(info.ModTime()) > 30*24*time.Hour {
			_ = os.Remove(filepath.Join(dir, info.Name()))
		}
	}
}

func serveThumbnail(w http.ResponseWriter, r *http.Request, b []byte, ct string) {
	serveCachedImage(w, r, b, ct, "private, max-age=300")
}

func serveCachedImage(w http.ResponseWriter, r *http.Request, b []byte, ct, policy string) {
	tag := fmt.Sprintf(`"%x"`, sha256.Sum256(b))
	w.Header().Set("ETag", tag)
	w.Header().Set("Cache-Control", policy)
	w.Header().Set("Vary", "Cookie")
	if r.Header.Get("If-None-Match") == tag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.Header().Set("Content-Type", ct)
	w.Header().Set("Content-Length", strconv.Itoa(len(b)))
	_, _ = w.Write(b)
}
