export const scales = [80, 90, 100, 110, 120]
export function readScale() {
  try {
    const value = Number(localStorage.getItem('vault-zoom'))
    return scales.includes(value) ? value : 90
  } catch {
    return 90
  }
}
export function applyScale(value: number) {
  document.documentElement.style.setProperty('--ui-scale', String(value / 100))
}
