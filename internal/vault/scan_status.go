package vault

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strconv"
)

func setTx(tx *sql.Tx, k, v string) error {
	_, err := tx.Exec(`INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, k, v)
	return err
}

func ensureScanTx(tx *sql.Tx, account string, full bool) (Job, error) {
	title := "检查资源可用性"
	if full {
		title = "核对已转移的全部文件"
	}
	// The worker resolves the active root at execution time. A queued check
	// inherits the full scan marker in the same transaction as adoption.
	j, e := jobScan(tx.QueryRow(`SELECT `+jobCols+` FROM jobs WHERE account_id=? AND kind='scan' AND state IN ('running','queued','waiting','retry') AND (NOT ? OR state<>'running') ORDER BY state='running' DESC,created LIMIT 1`, account, full))
	if errors.Is(e, sql.ErrNoRows) {
		return enqueueTx(tx, account, "scan", title, JobData{})
	}
	if e == nil && full {
		j.Title = title
		_, e = tx.Exec(`UPDATE jobs SET title=?,next_run=0,state='queued' WHERE id=?`, title, j.ID)
	}
	return j, e
}

func (a *App) requestScan(auto bool) (Job, error) {
	a.gate.RLock()
	defer a.gate.RUnlock()
	a.jobMu.Lock()
	defer a.jobMu.Unlock()
	id := a.active()
	if auto {
		m, _ := strconv.Atoi(a.Store.Get("scan_minutes"))
		last, _ := strconv.ParseInt(a.Store.Get("last_auto_scan:"+id), 10, 64)
		if m <= 0 || now()-last < int64(m)*60 {
			return Job{}, nil
		}
	}
	if !a.accountJobAllowed(id, "scan") {
		return Job{}, a.accountFailure(id)
	}
	tx, err := a.Store.DB.Begin()
	if err != nil {
		return Job{}, err
	}
	defer tx.Rollback()
	j, err := ensureScanTx(tx, id, false)
	if err != nil {
		return Job{}, err
	}
	if auto {
		if err = setTx(tx, "last_auto_scan:"+id, strconv.FormatInt(now(), 10)); err != nil {
			return Job{}, err
		}
	}
	return j, tx.Commit()
}

type scanStatus struct {
	Last  int64  `json:"last"`
	Next  int64  `json:"next"`
	Error string `json:"error"`
	Phase string `json:"phase"`
	Job   *Job   `json:"job,omitempty"`
}

func (a *App) scanInfo(id string) scanStatus {
	if id == "" {
		return scanStatus{Phase: "未连接"}
	}
	info := scanStatus{Phase: "可用", Error: a.Store.Get("scan_error:" + id)}
	info.Last, _ = strconv.ParseInt(a.Store.Get("last_scan:"+id), 10, 64)
	if m, _ := strconv.ParseInt(a.Store.Get("scan_minutes"), 10, 64); m > 0 {
		last, _ := strconv.ParseInt(a.Store.Get("last_auto_scan:"+id), 10, 64)
		info.Next = max(now(), last+m*60)
	}
	if !a.accountJobAllowed(id, "scan") {
		info.Next = 0
		info.Phase = "需处理"
	}
	pending := a.Store.Get("root_scan_pending:"+id) != ""
	for _, kind := range []string{"root", "scan"} {
		j, e := jobScan(a.Store.DB.QueryRow(`SELECT `+jobCols+` FROM jobs WHERE account_id=? AND kind=? ORDER BY (state IN ('queued','running','retry','waiting')) DESC,created DESC,rowid DESC LIMIT 1`, id, kind))
		if e != nil {
			continue
		}
		active := j.State == "queued" || j.State == "running" || j.State == "retry" || j.State == "waiting"
		if kind == "root" && !active && j.State == "completed" {
			continue
		}
		j.Data = nil
		info.Job = &j
		if active {
			if kind == "root" {
				info.Phase = "准备目录"
			} else {
				info.Phase = "核对文件"
			}
			return info
		}
		if j.State != "completed" {
			info.Phase = "需处理"
			return info
		}
	}
	if pending || info.Error != "" || a.Store.Get("root_path:"+id) != a.rootPath() {
		info.Phase = "需处理"
	}
	return info
}

type scanGroup struct {
	Source string `json:"source"`
	Mode   string `json:"mode"`
	Count  int    `json:"count"`
	Bytes  int64  `json:"bytes"`
}

func (a *App) finishScan(ctx context.Context, j *Job, d *JobData, monitor string) error {
	d.ScanReport = nil
	auto := 0
	if a.accountJobAllowed(j.AccountID, "recover") {
		n, e := a.enqueueTelDriveMissing(ctx, j, monitor, &d.ScanReport)
		if e != nil {
			return e
		}
		auto = n
	}
	// Exclude reservations, including the exact-node recoveries just enqueued.
	rows, e := a.Store.DB.Query(resourceJobsCTE+`SELECT COALESCE(NULLIF(s.kind,''),'目录或无来源'),COUNT(*),SUM(CASE WHEN n.kind='file' THEN n.size ELSE 0 END)
 FROM nodes n LEFT JOIN bindings b ON b.node_id=n.id AND b.account_id=? LEFT JOIN sources s ON s.id=n.source_id
 WHERE n.trashed=0 AND n.id<>'root' AND `+recoveryNeededSQL+` AND NOT EXISTS(SELECT 1 FROM resource_jobs r WHERE r.node_id=n.id)
 GROUP BY 1 ORDER BY 1`, j.AccountID, j.AccountID)
	if e != nil {
		return e
	}
	defer rows.Close()
	manual := 0
	for rows.Next() {
		g := scanGroup{Mode: "手动处理"}
		if e = rows.Scan(&g.Source, &g.Count, &g.Bytes); e != nil {
			return e
		}
		manual += g.Count
		d.ScanReport = append(d.ScanReport, g)
	}
	d.Note = fmt.Sprintf("自动补回已排队 %d 项，待手动处理 %d 项", auto, manual)
	return rows.Err()
}

func (a *App) recordSuccessfulScan(account string) error {
	tx, e := a.Store.DB.Begin()
	if e != nil {
		return e
	}
	defer tx.Rollback()
	stamp := strconv.FormatInt(now(), 10)
	for key, value := range map[string]string{"last_scan": stamp, "last_scan:" + account: stamp, "last_auto_scan:" + account: stamp, "scan_error:" + account: ""} {
		if e = setTx(tx, key, value); e != nil {
			return e
		}
	}
	return tx.Commit()
}
