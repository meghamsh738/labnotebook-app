export type PasteGridIssue = {
  row: number
  col: number
  message: string
}

export type PasteGridProps = {
  value: string
  onChange: (value: string) => void
  label: string
  issues?: PasteGridIssue[]
  placeholder?: string
  disabled?: boolean
  hasHeader?: boolean
  onHeaderChange?: (enabled: boolean) => void
  minColumns?: number
  id?: string
}

export function parseGrid(text: string): string[][]
export function serializeGrid(rows: string[][]): string
export function mountGrid(
  host: HTMLElement,
  props: PasteGridProps,
): {
  update(props: Partial<PasteGridProps>): void
  destroy(): void
  focus(): void
}
