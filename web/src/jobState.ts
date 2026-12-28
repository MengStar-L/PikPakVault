export const stateLabels: Record<string, string> = { present: '已保存', missing: '远端缺失', unbound: '待恢复', drift: '路径有变化', conflict: '内容冲突', unknown: '待检查', pending: '处理中', trashed: '回收站', queued: '排队中', running: '进行中', waiting: '云端处理中', waiting_space: '等待磁盘空间', retry: '等待重试', paused: '已暂停', attention: '需要处理', partial: '部分完成', failed: '失败', completed: '已完成', cancelled: '已取消', ready: '可用', unverified: '待验证', verification_required: '需要安全验证', blocked: '已限制 / 冻结', auth_required: '登录失效', quota_exceeded: '空间不足', error: '连接异常' }

// The durable scheduler state stays waiting; the reason only changes its label.
export function jobDisplayState(job: { state: string; wait_reason?: string }) {
  return job.state === 'waiting' && job.wait_reason === 'disk_space' ? 'waiting_space' : job.state
}
