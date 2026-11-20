import type {ClipboardContent, CopySelection} from '../common/types'

const CELL_STYLE = 'border: 1px solid #ccc;'

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

function toTextField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value
}

export function selectColumns<T>(row: T[], selection: CopySelection): T[] {
  return selection.cols === null ? row : row.slice(selection.cols.start, selection.cols.end + 1)
}

export class ClipboardBuilder {
  private textLines: string[] = []
  private htmlParts: string[] = ['<table style="border-collapse: collapse;">']
  private rowCount = 0

  constructor(private selection: CopySelection) {}

  get rows(): number {
    return this.rowCount
  }

  addHeader(names: string[]): void {
    if (!this.selection.includeColumnNames) return
    const cells = names.map((name) => `<th style="${CELL_STYLE}">${escapeHtml(name)}</th>`)
    if (this.selection.includeRowNumbers) cells.unshift(`<th style="${CELL_STYLE}">*</th>`)
    this.htmlParts.push(`<tr>${cells.join('')}</tr>`)
    this.textLines.push(names.map(toTextField).join(','))
  }

  addRow(values: string[]): void {
    const cells = values.map((value) => `<td style="${CELL_STYLE}">${escapeHtml(value)}</td>`)
    if (this.selection.includeRowNumbers) {
      cells.unshift(`<td style="${CELL_STYLE}">${(this.selection.rows?.start ?? 0) + this.rowCount + 1}</td>`)
    }
    this.htmlParts.push(`<tr>${cells.join('')}</tr>`)
    this.textLines.push(values.map(toTextField).join(','))
    this.rowCount++
  }

  build(): ClipboardContent {
    return {text: this.textLines.join('\n'), html: `${this.htmlParts.join('')}</table>`}
  }
}
