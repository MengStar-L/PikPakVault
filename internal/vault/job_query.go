package vault

import (
	"database/sql"
	"net/http"
	"strconv"
)

type jobFilter struct {
	Account string `json:"account"`
	Search  string `json:"search"`
	Status  string `json:"status"`
}

const activeJobsSQL = `('running','queued','retry','waiting')`

func (f jobFilter) where(status bool) (string, []any, error) {
	w := "1=1"
	args := []any{}
	if f.Account != "" {
		w += " AND account_id=?"
		args = append(args, f.Account)
	}
	if f.Search != "" {
		w += ` AND instr(lower(title||' '||message||' '||coalesce((SELECT name FROM accounts WHERE id=jobs.account_id),'')),lower(?))>0`
		args = append(args, f.Search)
	}
	if status {
		switch f.Status {
		case "", "all":
		case "running":
			w += " AND state IN " + activeJobsSQL
		case "completed":
			w += " AND state='completed'"
		case "failed":
			w += " AND state IN " + retryableJobStates
		default:
			return "", nil, fail(400, "未知的任务分类")
		}
	}
	return w, args, nil
}
func (f jobFilter) retrySet(tx *sql.Tx, account string) (map[string]bool, jobRetrySummary, error) {
	summary := jobRetrySummary{AccountID: account}
	w, args, e := f.where(true)
	if e != nil {
		return nil, summary, e
	}
	rows, e := tx.Query("SELECT id FROM jobs WHERE "+w+" AND account_id=? AND state IN "+retryableJobStates+" ORDER BY id", append(args, account)...)
	if e != nil {
		return nil, summary, e
	}
	defer rows.Close()
	match := map[string]bool{}
	ids := []string{}
	for rows.Next() {
		var id string
		if e = rows.Scan(&id); e != nil {
			return nil, summary, e
		}
		match[id] = true
		ids = append(ids, id)
	}
	summary.Count = len(ids)
	summary.Snapshot = tokenHash(jsonText(ids))
	return match, summary, rows.Err()
}
func (a *App) jobsList(w http.ResponseWriter, r *http.Request) error {
	q := r.URL.Query()
	f := jobFilter{q.Get("account"), q.Get("search"), q.Get("status")}
	limit, _ := strconv.Atoi(q.Get("limit"))
	if limit <= 0 || limit > 500 {
		limit = 500
	}
	page, _ := strconv.Atoi(q.Get("page"))
	page = max(0, page)
	tx, e := a.Store.DB.BeginTx(r.Context(), nil)
	if e != nil {
		return e
	}
	defer tx.Rollback()
	_, summary, e := f.retrySet(tx, a.activeFromTx(tx))
	if e != nil {
		return e
	}
	base, args, _ := f.where(false)
	var all, running, completed, failed int
	if e = tx.QueryRow(`SELECT COUNT(*),COUNT(*) FILTER(WHERE state IN `+activeJobsSQL+`),COUNT(*) FILTER(WHERE state='completed'),COUNT(*) FILTER(WHERE state IN `+retryableJobStates+`) FROM jobs WHERE `+base, args...).Scan(&all, &running, &completed, &failed); e != nil {
		return e
	}
	counts := map[string]int{"all": all, "running": running, "completed": completed, "failed": failed}
	total := all
	if f.Status != "" {
		total = counts[f.Status]
	}
	where, args, _ := f.where(true)
	rows, e := tx.Query("SELECT "+jobCols+" FROM jobs WHERE "+where+" ORDER BY (state IN "+activeJobsSQL+") DESC,created DESC,id DESC LIMIT ? OFFSET ?", append(args, limit, page*limit)...)
	if e != nil {
		return e
	}
	defer rows.Close()
	jobs := []Job{}
	for rows.Next() {
		j, err := jobScan(rows)
		if err != nil {
			return err
		}
		jobs = append(jobs, j)
	}
	if e = rows.Err(); e != nil {
		return e
	}
	writeJSON(w, 200, map[string]any{"jobs": jobs, "total": total, "counts": counts, "retry_summary": summary})
	return nil
}
