package vault

import (
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"sync"
	"time"
)

// Only cache small image responses. Video payloads and expiring CDN URLs never
// enter this directory or the backup database.
type thumbnailCache struct {
	locks  [32]sync.Mutex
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
func readCover(file string) ([]byte, string) {
	f, err := os.Open(file)
	if err != nil {
		return nil, ""
	}
	defer f.Close()
	stat, err := f.Stat()
	if err != nil || !stat.Mode().IsRegular() || stat.Size() > 5<<20 || time.Since(stat.ModTime()) > 30*24*time.Hour {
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

func serveThumbnail(w http.ResponseWriter, b []byte, ct string) {
	w.Header().Set("Content-Type", ct)
	w.Header().Set("Content-Length", strconv.Itoa(len(b)))
	w.Header().Set("Cache-Control", "private, max-age=300")
	w.Header().Set("Vary", "Cookie")
	_, _ = w.Write(b)
}
