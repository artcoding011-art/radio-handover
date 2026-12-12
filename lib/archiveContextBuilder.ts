import { ArchiveAttachment, ArchivePost, ARCHIVE_MAX_FILE_BYTES } from './archiveTypes'
import { downloadArchiveFile, getArchiveIndex, getArchivePost } from './githubArchive'
import { downloadSupabaseArchiveFile } from './supabaseArchive'
import {
  extractTextFromBuffer,
  isSupportedArchiveFile,
  stripHtmlToReadableText,
} from './archiveFileParser'

export interface ArchiveContextResult {
  context: string
  summary: string
  postCount: number
  parsedFileCount: number
  githubFileCount: number
  supabaseFileCount: number
}

interface CachedExtractedText {
  text: string
  note?: string
  fetchedAt: number
}

interface ArchiveTextCacheStore {
  entries: Map<string, CachedExtractedText>
  inflight: Map<string, Promise<CachedExtractedText>>
}

const TEXT_CACHE_TTL_MS = 60 * 60 * 1000 // 1시간
const MAX_POSTS_TO_LOAD = 30
const MAX_FILES_TO_PARSE = 10
const MAX_POST_BODY_CHARS = 4000
const MAX_FILE_CHARS = 20000
const MAX_TOTAL_CONTEXT_CHARS = 120000

const globalForArchiveText = globalThis as unknown as {
  __radioArchiveTextCache?: ArchiveTextCacheStore
}

const textCacheStore: ArchiveTextCacheStore =
  globalForArchiveText.__radioArchiveTextCache ??
  (globalForArchiveText.__radioArchiveTextCache = {
    entries: new Map(),
    inflight: new Map(),
  })

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`
}

function extractQueryKeywords(query: string): string[] {
  const stopWords = new Set([
    '알려줘', '알려주세요', '찾아줘', '찾아주세요', '어디', '무엇', '뭐야', '있어', '있나요',
    '어떻게', '대해', '대한', '관련', '내용', '자료', '자료실', '파일', '문서', '정리해줘',
    '요약해줘', '보여줘', '확인', '조회', '검색', '에서', '으로', '하고', '하는', '있는',
  ])
  const tokens = query
    .toLowerCase()
    .replace(/[^가-힣a-z0-9\s_-]/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !stopWords.has(t))

  return Array.from(new Set(tokens))
}

function scoreTextByKeywords(text: string, keywords: string[]): number {
  if (keywords.length === 0 || !text) return 0
  const lower = text.toLowerCase()
  let score = 0
  for (const kw of keywords) {
    if (lower.includes(kw)) {
      score += 1
    }
  }
  return score
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let nextIdx = 0

  async function run() {
    while (nextIdx < items.length) {
      const idx = nextIdx++
      results[idx] = await worker(items[idx])
    }
  }

  const runners = Array.from({ length: Math.min(limit, items.length) }, () => run())
  await Promise.all(runners)
  return results
}

async function getAttachmentExtractedText(
  att: ArchiveAttachment
): Promise<CachedExtractedText> {
  const storage = att.storage === 'supabase' ? 'supabase' : 'github'
  const cacheKey = `${storage}:${att.path}:${att.size}:${att.uploadedAt || ''}`

  const cached = textCacheStore.entries.get(cacheKey)
  if (cached && Date.now() - cached.fetchedAt < TEXT_CACHE_TTL_MS) {
    return cached
  }

  const inflight = textCacheStore.inflight.get(cacheKey)
  if (inflight) return inflight

  const task = (async (): Promise<CachedExtractedText> => {
    if (!isSupportedArchiveFile(att.name)) {
      return {
        text: '',
        note: '텍스트 추출 미지원 형식',
        fetchedAt: Date.now(),
      }
    }

    if (att.size > ARCHIVE_MAX_FILE_BYTES) {
      return {
        text: '',
        note: `파일 크기 한도 초과 (${formatFileSize(att.size)})`,
        fetchedAt: Date.now(),
      }
    }

    let buffer: Buffer | null = null
    if (storage === 'supabase') {
      buffer = await downloadSupabaseArchiveFile(att.path)
    } else {
      const downloaded = await downloadArchiveFile(att.path)
      buffer = downloaded?.buffer ?? null
    }

    if (!buffer) {
      return {
        text: '',
        note: '파일 다운로드 실패',
        fetchedAt: Date.now(),
      }
    }

    const parsed = await extractTextFromBuffer(buffer, att.name)
    if (parsed.error) {
      return {
        text: '',
        note: `텍스트 추출 실패 (${parsed.error})`,
        fetchedAt: Date.now(),
      }
    }

    if (parsed.unsupported) {
      return {
        text: '',
        note: '텍스트 추출 미지원 형식',
        fetchedAt: Date.now(),
      }
    }

    const trimmedText = parsed.text.trim()
    const entry: CachedExtractedText = trimmedText
      ? { text: trimmedText, fetchedAt: Date.now() }
      : {
          text: '',
          note: '추출된 텍스트 없음 (이미지/스캔 문서일 수 있음)',
          fetchedAt: Date.now(),
        }

    textCacheStore.entries.set(cacheKey, entry)
    return entry
  })().finally(() => {
    textCacheStore.inflight.delete(cacheKey)
  })

  textCacheStore.inflight.set(cacheKey, task)
  return task
}

export async function buildArchiveContext(query: string): Promise<ArchiveContextResult> {
  const index = await getArchiveIndex()
  const allSummaries = index.posts || []

  if (allSummaries.length === 0) {
    return {
      context: '',
      summary: '자료실에 등록된 게시글이 없습니다.',
      postCount: 0,
      parsedFileCount: 0,
      githubFileCount: 0,
      supabaseFileCount: 0,
    }
  }

  const keywords = extractQueryKeywords(query)

  // 관련도 점수순 -> 최신순 정렬 후 상위 게시글 상세 로드
  const rankedSummaries = [...allSummaries]
    .map((summary) => {
      const hay = `${summary.title} ${(summary.attachmentNames || []).join(' ')}`
      return {
        summary,
        score: scoreTextByKeywords(hay, keywords),
      }
    })
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score
      return b.summary.no - a.summary.no
    })
    .slice(0, MAX_POSTS_TO_LOAD)

  const loadedPosts = (
    await mapWithConcurrency(rankedSummaries, 6, async ({ summary, score }) => {
      try {
        const post = await getArchivePost(summary.id)
        if (!post) return null
        const bodyText = stripHtmlToReadableText(post.content)
        const totalScore = score * 2 + scoreTextByKeywords(bodyText, keywords)
        return { post, bodyText, score: totalScore }
      } catch (err) {
        console.warn(`[ArchiveContext] 게시글 로드 실패 (${summary.id}):`, err)
        return null
      }
    })
  ).filter((item): item is { post: ArchivePost; bodyText: string; score: number } => item !== null)

  // 본문 점수까지 반영해 재정렬
  loadedPosts.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    return b.post.no - a.post.no
  })

  // 파싱 대상 첨부파일 선정 (GitHub + Supabase 모두 포함)
  interface AttachmentTarget {
    postId: string
    attachment: ArchiveAttachment
    score: number
    postNo: number
  }

  const candidateFiles: AttachmentTarget[] = []
  for (const { post, score } of loadedPosts) {
    for (const att of post.attachments || []) {
      if (att.isImage) continue
      const fileScore = score + scoreTextByKeywords(att.name, keywords) * 3
      candidateFiles.push({
        postId: post.id,
        attachment: att,
        score: fileScore,
        postNo: post.no,
      })
    }
  }

  // 관련도 높은 순 -> 최신순으로 최대 MAX_FILES_TO_PARSE개 선정
  candidateFiles.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    return b.postNo - a.postNo
  })
  const filesToParse = candidateFiles.slice(0, MAX_FILES_TO_PARSE)

  // 병렬 다운로드 및 텍스트 추출 (동시 4개)
  const parsedMap = new Map<string, CachedExtractedText>()
  await mapWithConcurrency(filesToParse, 4, async (target) => {
    const res = await getAttachmentExtractedText(target.attachment)
    parsedMap.set(`${target.postId}:${target.attachment.path}`, res)
  })

  let parsedFileCount = 0
  let githubFileCount = 0
  let supabaseFileCount = 0
  let totalChars = 0

  const sections: string[] = []

  // 전체 자료실 목차 요약 (혹시 MAX_POSTS_TO_LOAD 초과 시에도 존재 인지 가능)
  const tocLines = allSummaries.map((p) => {
    const files = p.attachmentNames?.length ? ` | 첨부: ${p.attachmentNames.join(', ')}` : ''
    return `- #${p.no} ${p.title} (${p.createdAt.slice(0, 10)}, 작성자: ${p.author})${files}`
  })
  sections.push(`[자료실 전체 게시글 목록 (${allSummaries.length}건)]\n${tocLines.join('\n')}`)
  totalChars += sections[0].length

  for (const { post, bodyText } of loadedPosts) {
    if (totalChars >= MAX_TOTAL_CONTEXT_CHARS) break

    const postLines: string[] = []
    postLines.push(`◆ [자료실 #${post.no}] ${post.title}`)
    postLines.push(`  작성자: ${post.author} | 작성일: ${post.createdAt.slice(0, 10)}`)

    if (bodyText) {
      const clippedBody =
        bodyText.length > MAX_POST_BODY_CHARS
          ? bodyText.slice(0, MAX_POST_BODY_CHARS) + '\n...(본문 일부 생략)'
          : bodyText
      postLines.push(`  [본문]\n${clippedBody}`)
    }

    for (const att of post.attachments || []) {
      if (att.isImage) continue
      const storageLabel = att.storage === 'supabase' ? '대용량 DB/Storage' : 'GitHub'
      const extracted = parsedMap.get(`${post.id}:${att.path}`)

      if (extracted?.text) {
        parsedFileCount++
        if (att.storage === 'supabase') supabaseFileCount++
        else githubFileCount++

        const remainingBudget = Math.max(0, MAX_TOTAL_CONTEXT_CHARS - totalChars)
        const limit = Math.min(MAX_FILE_CHARS, remainingBudget)
        if (limit > 200) {
          const clipped =
            extracted.text.length > limit
              ? extracted.text.slice(0, limit) + '\n...(파일 내용 일부 생략)'
              : extracted.text
          postLines.push(
            `  [첨부파일: ${att.name} (${storageLabel}, ${formatFileSize(att.size)})]\n${clipped}`
          )
        } else {
          postLines.push(
            `  [첨부파일: ${att.name} (${storageLabel}, ${formatFileSize(att.size)})] (컨텍스트 길이 한도로 생략)`
          )
        }
      } else if (extracted?.note) {
        postLines.push(
          `  [첨부파일: ${att.name} (${storageLabel}, ${formatFileSize(att.size)})] (${extracted.note})`
        )
      } else {
        postLines.push(
          `  [첨부파일: ${att.name} (${storageLabel}, ${formatFileSize(att.size)})] (미열람)`
        )
      }
    }

    const block = postLines.join('\n')
    sections.push(block)
    totalChars += block.length
  }

  const context = `=== 자료실 참고 데이터 (전체 기간 · 게시글 ${loadedPosts.length}건) ===\n\n${sections.join('\n\n---\n\n')}`

  const fileDetailParts: string[] = []
  if (githubFileCount > 0) fileDetailParts.push(`GitHub ${githubFileCount}건`)
  if (supabaseFileCount > 0) fileDetailParts.push(`대용량 DB ${supabaseFileCount}건`)

  const fileSummary =
    parsedFileCount > 0
      ? ` · 첨부파일 ${parsedFileCount}건(${fileDetailParts.join(', ')})`
      : ''

  const summary = `자료실 게시글 ${loadedPosts.length}건${fileSummary}`

  return {
    context,
    summary,
    postCount: loadedPosts.length,
    parsedFileCount,
    githubFileCount,
    supabaseFileCount,
  }
}
