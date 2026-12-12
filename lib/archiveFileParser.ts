import JSZip from 'jszip'
import * as xlsx from 'xlsx'
import mammoth from 'mammoth'

const TEXT_EXTENSIONS = new Set([
  '.txt',
  '.md',
  '.csv',
  '.json',
  '.xml',
  '.html',
  '.htm',
  '.log',
])

const SUPPORTED_EXTENSIONS = new Set([
  ...Array.from(TEXT_EXTENSIONS),
  '.pdf',
  '.xlsx',
  '.xls',
  '.docx',
  '.pptx',
  '.hwpx',
])

export function getFileExtension(fileName: string): string {
  const idx = fileName.lastIndexOf('.')
  if (idx < 0) return ''
  return fileName.slice(idx).toLowerCase()
}

export function isSupportedArchiveFile(fileName: string): boolean {
  return SUPPORTED_EXTENSIONS.has(getFileExtension(fileName))
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
}

/**
 * 게시글 본문(HTML/Markdown)에서 표 구조를 최대한 유지하며 순수 텍스트로 변환
 */
export function stripHtmlToReadableText(raw: string): string {
  if (!raw) return ''
  let text = raw
    // 스크립트/스타일 제거
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    // 표 셀 구분
    .replace(/<\/(td|th)>/gi, ' | ')
    // 줄바꿈 태그
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6]|blockquote)>/gi, '\n')
    // 나머지 HTML 태그 제거
    .replace(/<[^>]+>/g, '')

  text = decodeXmlEntities(text)
    .replace(/&nbsp;/gi, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  return text
}

async function parsePdfBuffer(buffer: Buffer): Promise<string> {
  // pdf-parse v2 (PDFParse class) 또는 v1 (function) 호환 처리
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const pdfParseMod = require('pdf-parse')

  if (typeof pdfParseMod === 'function') {
    const data = await pdfParseMod(buffer)
    return (data?.text || '').trim()
  }

  if (pdfParseMod?.PDFParse) {
    const parser = new pdfParseMod.PDFParse({ data: buffer })
    try {
      const result = await parser.getText()
      return (result?.text || '').trim()
    } finally {
      if (typeof parser.destroy === 'function') {
        await parser.destroy().catch(() => {})
      }
    }
  }

  throw new Error('지원되지 않는 pdf-parse 모듈 형식입니다.')
}

function parseExcelBuffer(buffer: Buffer): string {
  const workbook = xlsx.read(buffer, { type: 'buffer' })
  const parts: string[] = []

  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName]
    if (!sheet) continue
    const rows = xlsx.utils.sheet_to_json<any[]>(sheet, { header: 1, defval: '' })
    const cleanedRows = rows
      .map((row) =>
        (Array.isArray(row) ? row : [])
          .map((cell) => String(cell ?? '').replace(/\s+/g, ' ').trim())
      )
      .filter((row) => row.some((cell) => cell !== ''))
      .map((row) => {
        // 뒤쪽 빈 셀 제거
        let lastNonEmpty = row.length - 1
        while (lastNonEmpty >= 0 && row[lastNonEmpty] === '') lastNonEmpty--
        return row.slice(0, lastNonEmpty + 1).join(' | ')
      })

    if (cleanedRows.length > 0) {
      parts.push(`[시트: ${sheetName}]\n${cleanedRows.join('\n')}`)
    }
  }

  return parts.join('\n\n').trim()
}

async function parseDocxBuffer(buffer: Buffer): Promise<string> {
  const result = await mammoth.extractRawText({ buffer })
  return (result?.value || '').trim()
}

async function parsePptxBuffer(buffer: Buffer): Promise<string> {
  const zip = await JSZip.loadAsync(buffer)

  const slideEntries = Object.keys(zip.files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
    .sort((a, b) => {
      const numA = parseInt(a.match(/slide(\d+)\.xml/i)?.[1] || '0', 10)
      const numB = parseInt(b.match(/slide(\d+)\.xml/i)?.[1] || '0', 10)
      return numA - numB
    })

  const parts: string[] = []

  for (const slidePath of slideEntries) {
    const slideNum = slidePath.match(/slide(\d+)\.xml/i)?.[1] || ''
    const xml = await zip.files[slidePath].async('string')

    // 단락(<a:p>) 단위로 텍스트(<a:t>) 추출
    const paragraphs: string[] = []
    const pMatches = xml.match(/<a:p\b[\s\S]*?<\/a:p>/g) || []
    for (const pXml of pMatches) {
      const texts = Array.from(pXml.matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g))
        .map((m) => decodeXmlEntities(m[1]))
        .join('')
        .trim()
      if (texts) paragraphs.push(texts)
    }

    // 발표자 노트도 있으면 포함
    const notePath = `ppt/notesSlides/notesSlide${slideNum}.xml`
    if (zip.files[notePath]) {
      const noteXml = await zip.files[notePath].async('string')
      const noteTexts = Array.from(noteXml.matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g))
        .map((m) => decodeXmlEntities(m[1]))
        .join(' ')
        .trim()
      if (noteTexts && noteTexts !== slideNum) {
        paragraphs.push(`[노트] ${noteTexts}`)
      }
    }

    if (paragraphs.length > 0) {
      parts.push(`[슬라이드 ${slideNum}]\n${paragraphs.join('\n')}`)
    }
  }

  return parts.join('\n\n').trim()
}

async function parseHwpxBuffer(buffer: Buffer): Promise<string> {
  const zip = await JSZip.loadAsync(buffer)

  const sectionEntries = Object.keys(zip.files)
    .filter((name) => /^Contents\/section\d+\.xml$/i.test(name))
    .sort((a, b) => {
      const numA = parseInt(a.match(/section(\d+)\.xml/i)?.[1] || '0', 10)
      const numB = parseInt(b.match(/section(\d+)\.xml/i)?.[1] || '0', 10)
      return numA - numB
    })

  const parts: string[] = []

  for (const sectionPath of sectionEntries) {
    const xml = await zip.files[sectionPath].async('string')

    // 표 셀(<hp:tc>) 및 문단(<hp:p>) 경계를 살려 텍스트 추출
    const normalized = xml
      .replace(/<\/hp:tc>/gi, '\t')
      .replace(/<\/hp:tr>/gi, '\n')
      .replace(/<\/hp:p>/gi, '\n')

    // <hp:t>...</hp:t> 와 경계 문자만 추려내기 위해 태그 제거 방식 사용
    // 단, 메타데이터 태그 안의 숫자가 섞이지 않도록 hp:t 내부 텍스트 + 줄바꿈/탭만 추출
    const lines: string[] = []
    const rowOrParaBlocks = normalized.split('\n')
    for (const block of rowOrParaBlocks) {
      const cells = block.split('\t')
      const cellTexts = cells
        .map((cell) =>
          Array.from(cell.matchAll(/<(?:[a-zA-Z0-9_-]+:)?t\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?t>/g))
            .map((m) => decodeXmlEntities(m[1]))
            .join('')
            .replace(/\s+/g, ' ')
            .trim()
        )
        .filter(Boolean)

      if (cellTexts.length > 0) {
        lines.push(cellTexts.join(' | '))
      }
    }

    if (lines.length > 0) {
      parts.push(lines.join('\n'))
    }
  }

  return parts.join('\n\n').trim()
}

/**
 * 메모리 Buffer에서 파일 확장자별로 텍스트를 추출합니다.
 */
export async function extractTextFromBuffer(
  buffer: Buffer,
  fileName: string
): Promise<{ text: string; unsupported?: boolean; error?: string }> {
  const ext = getFileExtension(fileName)

  if (!SUPPORTED_EXTENSIONS.has(ext)) {
    return {
      text: '',
      unsupported: true,
    }
  }

  try {
    let text = ''

    if (TEXT_EXTENSIONS.has(ext)) {
      const raw = buffer.toString('utf-8')
      text = ext === '.html' || ext === '.htm' ? stripHtmlToReadableText(raw) : raw.trim()
    } else if (ext === '.pdf') {
      text = await parsePdfBuffer(buffer)
    } else if (ext === '.xlsx' || ext === '.xls') {
      text = parseExcelBuffer(buffer)
    } else if (ext === '.docx') {
      text = await parseDocxBuffer(buffer)
    } else if (ext === '.pptx') {
      text = await parsePptxBuffer(buffer)
    } else if (ext === '.hwpx') {
      text = await parseHwpxBuffer(buffer)
    }

    // 과도한 연속 공백 정리
    text = text.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
    return { text }
  } catch (err: any) {
    console.error(`[ArchiveFileParser] 파싱 실패 (${fileName}):`, err)
    return {
      text: '',
      error: err?.message || '파일 파싱 오류',
    }
  }
}
