export type Crumb = { id: string; name: string }
export type Location = { id: string; name: string; path: string; trail: Crumb[] }

export function folderChoice(trail: Crumb[], selected: Crumb | undefined, remote = false): Location {
  const path = selected ? [...trail, selected] : trail
  const last = path.at(-1)
  return {
    id: last?.id ?? (remote ? '' : 'root'),
    name: last?.name ?? (remote ? 'TelDrive' : '我的文件'),
    path: remote ? '/' + path.map((f) => f.name).join('/') : ['我的文件', ...path.map((f) => f.name)].join(' / '),
    trail: path,
  }
}

export function chosenFolder(rows: Crumb[], id: string, exclude: string[]) {
  return rows.find((f) => f.id === id && !exclude.includes(f.id))
}
export function canConfirmFolder(valid: boolean, selected: string, choice: Crumb | undefined, filtering: boolean) {
  return valid && (selected ? !!choice : !filtering)
}
