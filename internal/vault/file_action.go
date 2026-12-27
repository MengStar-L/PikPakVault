package vault

import (
	"database/sql"
	"net/http"
	"sort"
	"strconv"
	"strings"
)

type fileCommand struct {
	Account   *string          `json:"account_id"`
	Preview   bool             `json:"preview"`
	Snapshot  string           `json:"snapshot"`
	Batch     bool             `json:"batch"`
	Revisions map[string]int64 `json:"revisions"`
	IDs       []string         `json:"ids"`
	Action    string           `json:"action"`
	Name      string           `json:"name"`
	ParentID  string           `json:"parent_id"`
	Favorite  bool             `json:"favorite"`
	Confirm   bool             `json:"confirm"`
}

func nodePath(byID map[string]Node, id string) string {
	var parts []string
	for id != "" && id != "root" && len(parts) <= len(byID) {
		n, ok := byID[id]
		if !ok {
			break
		}
		parts = append(parts, n.Name)
		id = n.ParentID
	}
	for i, j := 0, len(parts)-1; i < j; i, j = i+1, j-1 {
		parts[i], parts[j] = parts[j], parts[i]
	}
	return "/" + strings.Join(parts, "/")
}
func underFolder(folders map[string]Node, id, parent string) bool {
	for i := 0; i <= len(folders) && id != ""; i++ {
		if id == parent {
			return true
		}
		if id == "root" {
			break
		}
		id = folders[id].ParentID
	}
	return false
}
func applyFiles(tx *sql.Tx, account string, v fileCommand, nodes []Node, job *Job) error {
	var e error
	selected := map[string]bool{}
	for _, id := range v.IDs {
		selected[id] = true
	}
	for _, n := range nodes {
		switch v.Action {
		case "favorite":
			if selected[n.ID] {
				_, e = tx.Exec(`UPDATE nodes SET favorite=?,modified=? WHERE id=?`, v.Favorite, now(), n.ID)
			}
		case "rename", "move":
			if selected[n.ID] {
				p, name := n.ParentID, n.Name
				if v.Action == "rename" {
					name = v.Name
				} else {
					p = v.ParentID
				}
				var collision int
				if e = tx.QueryRow(`SELECT COUNT(*) FROM nodes WHERE parent_id=? AND name=? AND id<>? AND trashed=0`, p, name, n.ID).Scan(&collision); e != nil {
					return e
				}
				if collision > 0 {
					return fail(409, "Destination already contains this name")
				}
				_, e = tx.Exec(`UPDATE nodes SET parent_id=?,name=?,modified=?,revision=revision+1 WHERE id=?`, p, name, now(), n.ID)
				if e == nil {
					_, e = tx.Exec(`UPDATE bindings SET state='drift' WHERE node_id=? AND state='present'`, n.ID)
				}
			}
		case "trash", "restore":
			trashed := v.Action == "trash"
			_, e = tx.Exec(`UPDATE nodes SET trashed=?,modified=?,revision=revision+1 WHERE id=?`, trashed, now(), n.ID)
		case "purge":
			_, e = tx.Exec(`DELETE FROM nodes WHERE id=?`, n.ID)
		default:
			return fail(400, "Unknown file action")
		}
		if e != nil {
			return e
		}
	}

	if v.Action != "favorite" && v.Action != "purge" {
		kind := "sync"
		if v.Action == "trash" {
			kind = "trash"
		}
		if v.Action == "restore" {
			kind = "recover"
		}
		*job, e = enqueueTx(tx, account, kind, v.Action+" · "+strconv.Itoa(len(v.IDs))+" items", JobData{NodeIDs: v.IDs})
		if e != nil {
			return e
		}
	}

	return nil
}
func (a *App) filesAction(w http.ResponseWriter, r *http.Request) error {
	var v fileCommand
	if e := decode(r, &v); e != nil {
		return e
	}
	if v.Account == nil || len(v.IDs) == 0 || contains(v.IDs, "root") {
		return fail(400, "请选择账号和有效文件")
	}
	switch v.Action {
	case "rename":
		if len(v.IDs) != 1 || ValidName(v.Name) != nil {
			return fail(400, "请选择单个项目并输入有效名称")
		}
	case "trash", "restore", "favorite", "purge", "move":
	default:
		return fail(400, "未知文件操作")
	}
	a.gate.RLock()
	defer a.gate.RUnlock()
	tx, e := a.Store.DB.BeginTx(r.Context(), nil)
	if e != nil {
		return e
	}
	defer tx.Rollback()
	account := a.activeFromTx(tx)
	if *v.Account != account {
		return fail(409, "当前账号已切换，请刷新并重新选择文件")
	}
	all, e := allNodes(tx, account)
	if e != nil {
		return e
	}
	byID := map[string]Node{}
	children := map[string][]string{}
	for _, n := range all {
		byID[n.ID] = n
		children[n.ParentID] = append(children[n.ParentID], n.ID)
	}
	if v.Action == "move" {
		if v.ParentID != "root" && byID[v.ParentID].Kind != "folder" {
			return fail(400, "目标目录无效")
		}
		active, err := localNodeActive(tx, v.ParentID)
		if err != nil {
			return err
		}
		if !active {
			return fail(409, "目标目录已删除")
		}
	}
	purge := v.Action == "purge"
	failed := map[string]string{}
	skipped := 0
	selected := map[string]bool{}
	for _, id := range v.IDs {
		n, ok := byID[id]
		rev, check := v.Revisions[id]
		if !ok || n.Trashed != (purge || v.Action == "restore") || check && rev != n.Revision {
			if !v.Batch || purge {
				return fail(409, "所选项目已变化，请刷新列表")
			}
			failed[id] = "项目已变化或不存在"
			continue
		}
		selected[id] = true
	}
	var roots []string
	for _, id := range v.IDs {
		if !selected[id] {
			continue
		}
		nested := false
		if v.Action != "favorite" {
			for p, i := byID[id].ParentID, 0; p != "root" && p != "" && i <= len(all); i++ {
				if selected[p] {
					nested = true
					break
				}
				p = byID[p].ParentID
			}
		}
		if !nested {
			roots = append(roots, id)
		}
	}
	// Each selected subtree is expanded once, even across batch boundaries.
	seen := map[string]bool{}
	groups := map[string][]Node{}
	for _, id := range roots {
		if seen[id] {
			continue
		}
		queue := []string{id}
		for len(queue) > 0 {
			key := queue[0]
			queue = queue[1:]
			if seen[key] {
				continue
			}
			seen[key] = true
			n := byID[key]
			if purge && !n.Trashed {
				return fail(409, "目录中有未删除的项目，请重新检查")
			}
			if v.Action == "move" && key == v.ParentID {
				return fail(400, "不能移动到自身或子目录")
			}
			if (v.Action == "trash" || v.Action == "restore") && n.Trashed != (v.Action == "restore") {
				continue
			}
			groups[id] = append(groups[id], n)
			if v.Action == "trash" || v.Action == "restore" || purge || v.Action == "move" {
				queue = append(queue, children[key]...)
			}
		}
	}
	unique := roots[:0]
	added := map[string]bool{}
	for _, id := range roots {
		if !added[id] {
			unique = append(unique, id)
			added[id] = true
		}
	}
	roots = unique
	skipped = len(v.IDs) - len(roots) - len(failed)
	if purge {
		paths := []string{}
		records := []string{}
		folders := 0
		for id := range seen {
			n := byID[id]
			path := nodePath(byID, id)
			paths = append(paths, path)
			records = append(records, jsonText([]any{id, n.ParentID, n.Revision, path, n.Kind, n.Size, n.SourceID, n.Hash}))
			if n.Kind == "folder" {
				folders++
			}
		}
		sort.Strings(paths)
		sort.Strings(records)
		snapshot := tokenHash(jsonText([]any{account, records}))
		if v.Preview {
			writeJSON(w, 200, map[string]any{"snapshot": snapshot, "paths": paths, "folders": folders, "files": len(paths) - folders})
			return nil
		}
		if !v.Confirm || v.Snapshot != snapshot {
			return fail(409, "删除范围已变化，请重新预览后确认")
		}
		var busy int
		if e = tx.QueryRow(`SELECT COUNT(*) FROM jobs WHERE state IN ('queued','running','waiting','retry','paused','attention')`).Scan(&busy); e != nil {
			return e
		}
		if busy > 0 {
			return fail(409, "请先完成或取消未结束的任务")
		}
	}
	var job Job
	succeeded := 0
	run := func(ids []string) error {
		part := v
		part.IDs = ids
		var nodes []Node
		for _, id := range ids {
			nodes = append(nodes, groups[id]...)
		}
		if _, err := tx.Exec("SAVEPOINT file_part"); err != nil {
			return err
		}
		var j Job
		err := applyFiles(tx, account, part, nodes, &j)
		if err != nil {
			if _, e := tx.Exec("ROLLBACK TO file_part"); e != nil {
				return e
			}
		}
		if _, e := tx.Exec("RELEASE file_part"); e != nil {
			return e
		}
		if err == nil {
			job = j
			succeeded += len(ids)
		}
		return err
	}
	for start := 0; start < len(roots); start += 500 {
		ids := roots[start:min(start+500, len(roots))]
		if err := run(ids); err != nil {
			if _, ok := err.(*httpError); !ok || !v.Batch || purge {
				return err
			}
			for _, id := range ids {
				if err := run([]string{id}); err != nil {
					if _, ok := err.(*httpError); !ok {
						return err
					}
					failed[id] = err.Error()
				}
			}
		}
	}
	if e = tx.Commit(); e != nil {
		return e
	}
	if succeeded > 0 {
		a.Store.Event("files", map[string]any{"action": v.Action, "count": succeeded})
		a.notify()
	}
	writeJSON(w, 200, map[string]any{"ok": true, "job": job, "succeeded": succeeded, "skipped": skipped, "failed": failed})
	return nil
}
