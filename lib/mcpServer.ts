import {
  deleteEntry,
  getAllDates,
  getDailySchedule,
  getDailyStaff,
  getDailyStaffDates,
  getDailyTask,
  getEntriesByMonth,
  getEntry,
  getGlobalStaff,
  getMwCompletionDates,
  getMwInspection,
  getWeeklySchedule,
  getWeeklyTask,
  saveDailySchedule,
  saveDailyStaff,
  saveDailyTask,
  saveEntry,
  saveMwInspection,
} from './db'
import { createEmptyEntry, HandoverEntry } from './types'
import { buildDbContext } from './dbContextBuilder'
import { buildArchiveContext } from './archiveContextBuilder'
import {
  createArchivePost,
  deleteArchivePost,
  downloadArchiveFile,
  getArchiveIndex,
  getArchivePost,
  sortArchivePosts,
  updateArchivePost,
} from './githubArchive'
import { downloadSupabaseArchiveFile } from './supabaseArchive'
import {
  extractTextFromBuffer,
  isSupportedArchiveFile,
  stripHtmlToReadableText,
} from './archiveFileParser'
import { ARCHIVE_MAX_FILE_BYTES } from './archiveTypes'

export interface JsonRpcRequest {
  jsonrpc: '2.0'
  id?: string | number | null
  method: string
  params?: Record<string, any>
}

export interface JsonRpcResponse {
  jsonrpc: '2.0'
  id: string | number | null
  result?: any
  error?: {
    code: number
    message: string
    data?: any
  }
}

interface McpToolDefinition {
  name: string
  description: string
  inputSchema: Record<string, any>
}

const SERVER_INFO = {
  name: 'kbs-changwon-radio-handover',
  version: '1.0.0',
}

const SUPPORTED_PROTOCOL_VERSIONS = ['2025-03-26', '2024-11-05']

function isValidDateStr(date: unknown): date is string {
  return typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)
}

function getTodayKst(): string {
  const now = new Date()
  const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000)
  return kst.toISOString().slice(0, 10)
}

function makeTextResult(data: unknown, isError = false) {
  const text = typeof data === 'string' ? data : JSON.stringify(data, null, 2)
  return {
    content: [{ type: 'text', text }],
    ...(isError ? { isError: true } : {}),
  }
}

export const MCP_TOOLS: McpToolDefinition[] = [
  // ── 통합 조회 / 검색 ──
  {
    name: 'get_overview',
    description:
      '지정 기간(기본 최근 7일)의 업무인계서, M/W 점검일지, 제작일정, 업무일정, 근무자 배정 데이터를 한 번에 요약 조회합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: '시작 날짜 (YYYY-MM-DD, 생략 시 최근 7일)' },
        to: { type: 'string', description: '종료 날짜 (YYYY-MM-DD, 생략 시 오늘)' },
        useHandover: { type: 'boolean', description: '업무인계서 포함 여부 (기본 true)' },
        useMwInspection: { type: 'boolean', description: 'M/W 점검일지 포함 여부 (기본 true)' },
        useSchedule: { type: 'boolean', description: '제작일정 포함 여부 (기본 true)' },
        useTask: { type: 'boolean', description: '업무일정 포함 여부 (기본 true)' },
        useStaff: { type: 'boolean', description: '근무자 배정 포함 여부 (기본 true)' },
      },
    },
  },
  {
    name: 'search_archive',
    description:
      '자료실의 전체 게시글 본문과 첨부파일(GitHub 일반 파일 + Supabase 대용량 파일: PDF, PPTX, XLSX, DOCX, HWPX 등)에서 키워드 관련 내용을 추출하여 반환합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: '검색할 키워드 또는 질문 (예: "E-SOP", "IP리스트", "비상연락망", "개시멘트")',
        },
      },
      required: ['query'],
    },
  },

  // ── 업무인계서 ──
  {
    name: 'list_handover_dates',
    description: '업무인계서가 저장된 날짜 목록을 조회합니다. month(YYYY-MM)를 지정하면 해당 월의 요약 목록을 반환합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        month: { type: 'string', description: '선택: 조회할 연월 (YYYY-MM, 예: 2026-12)' },
      },
    },
  },
  {
    name: 'get_handover',
    description: '특정 날짜(YYYY-MM-DD)의 업무인계서 전체 내용을 조회합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: '조회할 날짜 (YYYY-MM-DD)' },
        includeSignatureDataUrl: {
          type: 'boolean',
          description: '서명 이미지 Base64 Data URL 포함 여부 (기본 false)',
        },
      },
      required: ['date'],
    },
  },
  {
    name: 'upsert_handover',
    description:
      '특정 날짜의 업무인계서를 생성하거나 수정합니다. 기존 데이터가 있으면 전달된 필드만 안전하게 병합(기존 서명 및 미전달 항목 유지)합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: '날짜 (YYYY-MM-DD)' },
        근무자: { type: 'string', description: '근무자 이름' },
        결재자: { type: 'string', description: '결재자 이름' },
        현업주요사항: { type: 'string', description: 'R-Studio 현업주요사항 텍스트' },
        특이사항: { type: 'string', description: 'R-MCR 특이사항 텍스트' },
        rStudio: { type: 'object', description: 'R-Studio 섹션 전체/부분 객체 (선택)' },
        rMCR: { type: 'object', description: 'R-MCR 섹션 전체/부분 객체 (선택)' },
        afs: { type: 'object', description: 'AFS 섹션 전체/부분 객체 (선택)' },
      },
      required: ['date'],
    },
  },
  {
    name: 'delete_handover',
    description: '특정 날짜(YYYY-MM-DD)의 업무인계서를 삭제합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: '삭제할 날짜 (YYYY-MM-DD)' },
      },
      required: ['date'],
    },
  },

  // ── M/W 점검일지 ──
  {
    name: 'get_mw_inspection',
    description:
      '특정 날짜(YYYY-MM-DD)의 M/W 점검일지를 조회합니다. date 대신 year, month를 주면 해당 월의 점검 완료 날짜 목록을 반환합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: '조회할 날짜 (YYYY-MM-DD)' },
        year: { type: 'string', description: '월별 완료일 조회 시 연도 (YYYY)' },
        month: { type: 'string', description: '월별 완료일 조회 시 월 (MM, 예: 12)' },
      },
    },
  },
  {
    name: 'upsert_mw_inspection',
    description: '특정 날짜(YYYY-MM-DD)의 M/W 점검일지를 등록하거나 부분 수정합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: '날짜 (YYYY-MM-DD)' },
        data: {
          type: 'object',
          description:
            'M/W 점검 데이터 객체 (time, temperature, humidity, inspector, 1R_TX1, 1R_TX2, 2R_TX1, 2R_TX2, MFM_TX1, MFM_TX2)',
        },
      },
      required: ['date', 'data'],
    },
  },

  // ── 제작일정 ──
  {
    name: 'get_schedule',
    description:
      '특정 날짜(YYYY-MM-DD)의 라디오 제작일정(주간 고정 + 일일 추가 + 완료/취소 반영)을 조회합니다. date를 생략하면 주간 고정 편성표를 반환합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: '조회할 날짜 (YYYY-MM-DD, 생략 시 주간 고정 편성표 조회)' },
      },
    },
  },
  {
    name: 'upsert_daily_schedule',
    description: '특정 날짜(YYYY-MM-DD)의 일일 제작일정(1R/2R/MFM 프로그램, 완료/취소 ID)을 저장/수정합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: '날짜 (YYYY-MM-DD)' },
        '1R': { type: 'array', description: '1R 일일 추가 프로그램 배열 ({id, startTime, endTime, programName})' },
        '2R': { type: 'array', description: '2R 일일 추가 프로그램 배열' },
        MFM: { type: 'array', description: 'MFM 일일 추가 프로그램 배열' },
        canceledWeeklyIds: { type: 'array', items: { type: 'string' }, description: '취소된 주간 프로그램 ID 목록' },
        completedProgramIds: { type: 'array', items: { type: 'string' }, description: '완료된 프로그램 ID 목록' },
      },
      required: ['date'],
    },
  },

  // ── 업무일정 ──
  {
    name: 'get_tasks',
    description:
      '특정 날짜(YYYY-MM-DD)의 업무일정(주간 고정 + 일일 추가 + 완료/취소 반영)을 조회합니다. date를 생략하면 주간 고정 업무를 반환합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: '조회할 날짜 (YYYY-MM-DD, 생략 시 주간 고정 업무 조회)' },
      },
    },
  },
  {
    name: 'upsert_daily_tasks',
    description: '특정 날짜(YYYY-MM-DD)의 일일 업무일정(tasks, completedTaskIds, canceledWeeklyIds)을 저장/수정합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: '날짜 (YYYY-MM-DD)' },
        tasks: { type: 'array', description: '일일 추가 업무 배열 ({id, startTime, endTime, taskName})' },
        canceledWeeklyIds: { type: 'array', items: { type: 'string' }, description: '취소된 주간 업무 ID 목록' },
        completedTaskIds: { type: 'array', items: { type: 'string' }, description: '완료된 업무 ID 목록' },
      },
      required: ['date'],
    },
  },

  // ── 근무자 ──
  {
    name: 'get_staff',
    description:
      '전역 근무자 명단과 특정 날짜(YYYY-MM-DD)의 근무자 배정을 조회합니다. date를 생략하면 전역 명단과 배정된 날짜 목록을 반환합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: '선택: 조회할 날짜 (YYYY-MM-DD)' },
      },
    },
  },
  {
    name: 'upsert_daily_staff',
    description: '특정 날짜(YYYY-MM-DD)의 근무자 배정을 저장/수정합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: '날짜 (YYYY-MM-DD)' },
        assignments: {
          type: 'array',
          description:
            '근무자 배정 배열 ({id, name, role: "주 근무자"|"부 근무자", shift: "오전(09:00~14:00)"|"오후(14:00~18:00)"|"종일(09:00~18:00)", color})',
        },
      },
      required: ['date', 'assignments'],
    },
  },

  // ── 자료실 (GitHub + Supabase Storage) ──
  {
    name: 'list_archive_posts',
    description: '자료실 게시글 목록을 조회합니다. 검색어(query)로 제목/작성자/첨부파일명 필터링이 가능합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '선택: 검색어' },
        forceRefresh: { type: 'boolean', description: '캐시 무시하고 GitHub에서 새로 조회 (기본 false)' },
      },
    },
  },
  {
    name: 'get_archive_post',
    description:
      '자료실 게시글 ID로 상세 내용(본문 텍스트 + 첨부파일 목록)을 조회합니다. extractAttachments=true를 주면 GitHub 일반 파일 및 Supabase 대용량 첨부파일의 텍스트 내용까지 파싱해 반환합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '자료실 게시글 ID (예: 20261204-450586)' },
        extractAttachments: {
          type: 'boolean',
          description: '첨부파일(GitHub + Supabase 대용량 파일) 텍스트 내용 추출 여부 (기본 true)',
        },
      },
      required: ['id'],
    },
  },
  {
    name: 'create_archive_post',
    description: '자료실에 새 게시글을 작성합니다 (GitHub archive-data 브랜치에 저장).',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '게시글 제목' },
        content: { type: 'string', description: '게시글 본문 (Markdown 또는 HTML)' },
        author: { type: 'string', description: '작성자 (기본 "MCP")' },
        isNotice: { type: 'boolean', description: '공지글 여부 (기본 false)' },
      },
      required: ['title', 'content'],
    },
  },
  {
    name: 'update_archive_post',
    description:
      '기존 자료실 게시글을 수정합니다. 기존 첨부파일 및 이미지는 그대로 보존되며 전달한 항목(제목/본문/작성자/공지여부)만 업데이트합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '수정할 게시글 ID' },
        title: { type: 'string', description: '새 제목 (생략 시 기존 유지)' },
        content: { type: 'string', description: '새 본문 (생략 시 기존 유지)' },
        author: { type: 'string', description: '작성자 (생략 시 기존 유지)' },
        isNotice: { type: 'boolean', description: '공지글 여부 (생략 시 기존 유지)' },
      },
      required: ['id'],
    },
  },
  {
    name: 'delete_archive_post',
    description: '자료실 게시글과 연결된 첨부파일(GitHub + Supabase)을 삭제합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '삭제할 게시글 ID' },
      },
      required: ['id'],
    },
  },
]

const MCP_RESOURCES = [
  {
    uri: 'radio://summary/recent',
    name: '최근 7일 라디오 업무 요약',
    description: '최근 7일간의 업무인계서, M/W 점검일지, 제작일정, 업무일정, 근무자 배정 요약',
    mimeType: 'text/plain',
  },
  {
    uri: 'radio://archive/index',
    name: '자료실 전체 게시글 목록',
    description: '자료실에 등록된 모든 게시글 메타데이터 목록 (JSON)',
    mimeType: 'application/json',
  },
  {
    uri: 'radio://staff/global',
    name: '전체 근무자 명단',
    description: '시스템에 등록된 전역 근무자 목록 (JSON)',
    mimeType: 'application/json',
  },
]

async function executeTool(name: string, args: Record<string, any> = {}) {
  switch (name) {
    case 'get_overview': {
      const result = await buildDbContext(
        '',
        {
          useHandover: args.useHandover !== false,
          useMwInspection: args.useMwInspection !== false,
          useSchedule: args.useSchedule !== false,
          useTask: args.useTask !== false,
          useStaff: args.useStaff !== false,
          from: isValidDateStr(args.from) ? args.from : undefined,
          to: isValidDateStr(args.to) ? args.to : undefined,
        },
        7
      )
      return makeTextResult({
        summary: result.summary,
        daysLoaded: result.daysLoaded,
        context: result.context,
      })
    }

    case 'search_archive': {
      const query = String(args.query || '').trim()
      if (!query) return makeTextResult('query 파라미터를 입력해주세요.', true)
      const result = await buildArchiveContext(query)
      return makeTextResult({
        summary: result.summary,
        postCount: result.postCount,
        parsedFileCount: result.parsedFileCount,
        githubFileCount: result.githubFileCount,
        supabaseFileCount: result.supabaseFileCount,
        context: result.context,
      })
    }

    case 'list_handover_dates': {
      if (typeof args.month === 'string' && /^\d{4}-\d{2}$/.test(args.month)) {
        const entries = await getEntriesByMonth(args.month)
        return makeTextResult({
          month: args.month,
          count: entries.length,
          entries: entries.map((e) => ({
            date: e.date,
            근무자: e.근무자,
            결재자: e.결재자,
            hasSignature: Boolean(e.서명),
            현업주요사항: e.rStudio?.현업주요사항 || '',
            특이사항: e.rMCR?.특이사항 || '',
            updatedAt: e.updatedAt,
          })),
        })
      }
      const dates = await getAllDates()
      return makeTextResult({ total: dates.length, dates })
    }

    case 'get_handover': {
      if (!isValidDateStr(args.date)) {
        return makeTextResult('유효한 date(YYYY-MM-DD)를 입력해주세요.', true)
      }
      const entry = await getEntry(args.date)
      if (!entry) {
        return makeTextResult({ found: false, date: args.date, entry: null })
      }
      const includeSig = Boolean(args.includeSignatureDataUrl)
      return makeTextResult({
        found: true,
        entry: {
          ...entry,
          hasSignature: Boolean(entry.서명),
          서명: includeSig ? entry.서명 : entry.서명 ? '[생략됨 - includeSignatureDataUrl=true로 조회 가능]' : '',
        },
      })
    }

    case 'upsert_handover': {
      if (!isValidDateStr(args.date)) {
        return makeTextResult('유효한 date(YYYY-MM-DD)를 입력해주세요.', true)
      }
      const existing = await getEntry(args.date)
      const base: HandoverEntry = existing || createEmptyEntry(args.date)
      const nowIso = new Date().toISOString()

      const merged: HandoverEntry = {
        ...base,
        date: args.date,
        근무자: typeof args.근무자 === 'string' ? args.근무자 : base.근무자,
        결재자: typeof args.결재자 === 'string' ? args.결재자 : base.결재자,
        rStudio: {
          ...base.rStudio,
          ...(args.rStudio && typeof args.rStudio === 'object' ? args.rStudio : {}),
          체크항목: {
            ...base.rStudio.체크항목,
            ...(args.rStudio?.체크항목 && typeof args.rStudio.체크항목 === 'object'
              ? args.rStudio.체크항목
              : {}),
          },
          현업주요사항:
            typeof args.현업주요사항 === 'string'
              ? args.현업주요사항
              : typeof args.rStudio?.현업주요사항 === 'string'
                ? args.rStudio.현업주요사항
                : base.rStudio.현업주요사항,
        },
        rMCR: {
          ...base.rMCR,
          ...(args.rMCR && typeof args.rMCR === 'object' ? args.rMCR : {}),
          특이사항:
            typeof args.특이사항 === 'string'
              ? args.특이사항
              : typeof args.rMCR?.특이사항 === 'string'
                ? args.rMCR.특이사항
                : base.rMCR.특이사항,
        },
        afs: {
          ...base.afs,
          ...(args.afs && typeof args.afs === 'object' ? args.afs : {}),
        },
        createdAt: base.createdAt || nowIso,
        updatedAt: nowIso,
      }

      await saveEntry(merged)
      return makeTextResult({
        success: true,
        action: existing ? 'updated' : 'created',
        date: merged.date,
        근무자: merged.근무자,
        결재자: merged.결재자,
      })
    }

    case 'delete_handover': {
      if (!isValidDateStr(args.date)) {
        return makeTextResult('유효한 date(YYYY-MM-DD)를 입력해주세요.', true)
      }
      await deleteEntry(args.date)
      return makeTextResult({ success: true, deletedDate: args.date })
    }

    case 'get_mw_inspection': {
      if (isValidDateStr(args.date)) {
        const data = await getMwInspection(args.date)
        return makeTextResult({ found: Boolean(data), date: args.date, data })
      }
      if (args.year && args.month) {
        const monthPadded = String(args.month).padStart(2, '0')
        const dates = await getMwCompletionDates(String(args.year), monthPadded)
        return makeTextResult({ year: String(args.year), month: monthPadded, dates })
      }
      const today = getTodayKst()
      const data = await getMwInspection(today)
      return makeTextResult({ found: Boolean(data), date: today, data })
    }

    case 'upsert_mw_inspection': {
      if (!isValidDateStr(args.date)) {
        return makeTextResult('유효한 date(YYYY-MM-DD)를 입력해주세요.', true)
      }
      if (!args.data || typeof args.data !== 'object') {
        return makeTextResult('유효한 data 객체를 입력해주세요.', true)
      }
      const existing = (await getMwInspection(args.date)) || {}
      const merged = { ...existing, ...args.data }
      await saveMwInspection(args.date, merged)
      return makeTextResult({ success: true, date: args.date, data: merged })
    }

    case 'get_schedule': {
      const weekly = await getWeeklySchedule()
      if (!args.date) {
        return makeTextResult({ type: 'weekly', weekly })
      }
      if (!isValidDateStr(args.date)) {
        return makeTextResult('유효한 date(YYYY-MM-DD)를 입력해주세요.', true)
      }
      const daily = await getDailySchedule(args.date)
      const dayIdx = new Date(`${args.date}T00:00:00`).getDay() as 0 | 1 | 2 | 3 | 4 | 5 | 6
      const mediums = ['1R', '2R', 'MFM'] as const
      const merged: Record<string, any[]> = {}

      for (const medium of mediums) {
        const wProgs = (weekly?.[medium]?.[dayIdx] || []).filter(
          (p: any) => !daily?.canceledWeeklyIds?.includes(p.id)
        )
        const dProgs = daily?.[medium] || []
        merged[medium] = [...wProgs, ...dProgs]
          .sort((a: any, b: any) => String(a.startTime || '').localeCompare(String(b.startTime || '')))
          .map((p: any) => ({
            ...p,
            completed: Boolean(daily?.completedProgramIds?.includes(p.id)),
          }))
      }

      return makeTextResult({ date: args.date, merged, rawDaily: daily })
    }

    case 'upsert_daily_schedule': {
      if (!isValidDateStr(args.date)) {
        return makeTextResult('유효한 date(YYYY-MM-DD)를 입력해주세요.', true)
      }
      const existing = (await getDailySchedule(args.date)) || {
        '1R': [],
        '2R': [],
        MFM: [],
        canceledWeeklyIds: [],
        completedProgramIds: [],
      }
      const next = {
        ...existing,
        ...(Array.isArray(args['1R']) ? { '1R': args['1R'] } : {}),
        ...(Array.isArray(args['2R']) ? { '2R': args['2R'] } : {}),
        ...(Array.isArray(args.MFM) ? { MFM: args.MFM } : {}),
        ...(Array.isArray(args.canceledWeeklyIds) ? { canceledWeeklyIds: args.canceledWeeklyIds } : {}),
        ...(Array.isArray(args.completedProgramIds) ? { completedProgramIds: args.completedProgramIds } : {}),
      }
      await saveDailySchedule(args.date, next)
      return makeTextResult({ success: true, date: args.date, data: next })
    }

    case 'get_tasks': {
      const weekly = await getWeeklyTask()
      if (!args.date) {
        return makeTextResult({ type: 'weekly', weekly })
      }
      if (!isValidDateStr(args.date)) {
        return makeTextResult('유효한 date(YYYY-MM-DD)를 입력해주세요.', true)
      }
      const daily = await getDailyTask(args.date)
      const dayIdx = new Date(`${args.date}T00:00:00`).getDay() as 0 | 1 | 2 | 3 | 4 | 5 | 6
      const wTasks = (weekly?.[dayIdx] || []).filter(
        (t: any) => !daily?.canceledWeeklyIds?.includes(t.id)
      )
      const dTasks = daily?.tasks || []
      const merged = [...wTasks, ...dTasks]
        .sort((a: any, b: any) => String(a.startTime || '').localeCompare(String(b.startTime || '')))
        .map((t: any) => ({
          ...t,
          completed: Boolean(daily?.completedTaskIds?.includes(t.id)),
        }))

      return makeTextResult({ date: args.date, tasks: merged, rawDaily: daily })
    }

    case 'upsert_daily_tasks': {
      if (!isValidDateStr(args.date)) {
        return makeTextResult('유효한 date(YYYY-MM-DD)를 입력해주세요.', true)
      }
      const existing = (await getDailyTask(args.date)) || {
        tasks: [],
        canceledWeeklyIds: [],
        completedTaskIds: [],
      }
      const next = {
        ...existing,
        ...(Array.isArray(args.tasks) ? { tasks: args.tasks } : {}),
        ...(Array.isArray(args.canceledWeeklyIds) ? { canceledWeeklyIds: args.canceledWeeklyIds } : {}),
        ...(Array.isArray(args.completedTaskIds) ? { completedTaskIds: args.completedTaskIds } : {}),
      }
      await saveDailyTask(args.date, next)
      return makeTextResult({ success: true, date: args.date, data: next })
    }

    case 'get_staff': {
      const globalStaff = await getGlobalStaff()
      if (isValidDateStr(args.date)) {
        const daily = await getDailyStaff(args.date)
        return makeTextResult({ date: args.date, daily, globalStaff })
      }
      const assignedDates = await getDailyStaffDates()
      return makeTextResult({ globalStaff, assignedDates: assignedDates.dates })
    }

    case 'upsert_daily_staff': {
      if (!isValidDateStr(args.date)) {
        return makeTextResult('유효한 date(YYYY-MM-DD)를 입력해주세요.', true)
      }
      if (!Array.isArray(args.assignments)) {
        return makeTextResult('assignments 배열을 입력해주세요.', true)
      }
      await saveDailyStaff(args.date, { assignments: args.assignments })
      return makeTextResult({ success: true, date: args.date, assignments: args.assignments })
    }

    case 'list_archive_posts': {
      const index = await getArchiveIndex(Boolean(args.forceRefresh))
      let posts = sortArchivePosts(index.posts || [])
      const q = String(args.query || '').trim().toLowerCase()
      if (q) {
        posts = posts.filter(
          (p) =>
            p.title.toLowerCase().includes(q) ||
            p.author.toLowerCase().includes(q) ||
            (p.attachmentNames || []).some((n) => n.toLowerCase().includes(q))
        )
      }
      return makeTextResult({ total: posts.length, posts })
    }

    case 'get_archive_post': {
      const id = String(args.id || '').trim()
      if (!id) return makeTextResult('id 파라미터를 입력해주세요.', true)
      const post = await getArchivePost(id)
      if (!post) return makeTextResult({ found: false, id }, true)

      const extractAttachments = args.extractAttachments !== false
      const attachmentsWithText = []

      for (const att of post.attachments || []) {
        const storage = att.storage === 'supabase' ? 'supabase' : 'github'
        let extractedText: string | undefined
        let extractNote: string | undefined

        if (extractAttachments && !att.isImage) {
          if (!isSupportedArchiveFile(att.name)) {
            extractNote = '텍스트 추출 미지원 형식'
          } else if (att.size > ARCHIVE_MAX_FILE_BYTES) {
            extractNote = '파일 크기 한도 초과'
          } else {
            const buffer =
              storage === 'supabase'
                ? await downloadSupabaseArchiveFile(att.path)
                : (await downloadArchiveFile(att.path))?.buffer ?? null

            if (!buffer) {
              extractNote = '파일 다운로드 실패'
            } else {
              const parsed = await extractTextFromBuffer(buffer, att.name)
              if (parsed.error) extractNote = `추출 오류: ${parsed.error}`
              else if (parsed.text) extractedText = parsed.text.slice(0, 40000)
              else extractNote = '추출된 텍스트 없음 (이미지/스캔 문서일 수 있음)'
            }
          }
        }

        attachmentsWithText.push({
          id: att.id,
          name: att.name,
          size: att.size,
          storage,
          isImage: att.isImage,
          ...(extractedText !== undefined ? { extractedText } : {}),
          ...(extractNote ? { extractNote } : {}),
        })
      }

      return makeTextResult({
        id: post.id,
        no: post.no,
        title: post.title,
        author: post.author,
        isNotice: post.isNotice,
        createdAt: post.createdAt,
        updatedAt: post.updatedAt,
        contentText: stripHtmlToReadableText(post.content),
        rawContent: post.content,
        attachments: attachmentsWithText,
      })
    }

    case 'create_archive_post': {
      const title = String(args.title || '').trim()
      if (!title) return makeTextResult('title을 입력해주세요.', true)
      const post = await createArchivePost({
        title,
        author: String(args.author || 'MCP').trim() || 'MCP',
        isNotice: Boolean(args.isNotice),
        content: typeof args.content === 'string' ? args.content : '',
        attachments: [],
        images: [],
      })
      return makeTextResult({ success: true, post })
    }

    case 'update_archive_post': {
      const id = String(args.id || '').trim()
      if (!id) return makeTextResult('id를 입력해주세요.', true)
      const existing = await getArchivePost(id)
      if (!existing) return makeTextResult(`게시글(${id})을 찾을 수 없습니다.`, true)

      const updated = await updateArchivePost(id, {
        title: typeof args.title === 'string' && args.title.trim() ? args.title.trim() : existing.title,
        author: typeof args.author === 'string' && args.author.trim() ? args.author.trim() : existing.author,
        isNotice: typeof args.isNotice === 'boolean' ? args.isNotice : existing.isNotice,
        content: typeof args.content === 'string' ? args.content : existing.content,
        attachments: existing.attachments || [],
        images: existing.images || [],
      })
      return makeTextResult({ success: true, post: updated })
    }

    case 'delete_archive_post': {
      const id = String(args.id || '').trim()
      if (!id) return makeTextResult('id를 입력해주세요.', true)
      const ok = await deleteArchivePost(id)
      return makeTextResult({ success: ok, deletedId: id })
    }

    default:
      throw new Error(`알 수 없는 도구입니다: ${name}`)
  }
}

async function readResource(uri: string) {
  switch (uri) {
    case 'radio://summary/recent': {
      const result = await buildDbContext(
        '',
        {
          useHandover: true,
          useMwInspection: true,
          useSchedule: true,
          useTask: true,
          useStaff: true,
        },
        7
      )
      return {
        contents: [
          {
            uri,
            mimeType: 'text/plain',
            text: result.context || result.summary,
          },
        ],
      }
    }
    case 'radio://archive/index': {
      const index = await getArchiveIndex()
      return {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(sortArchivePosts(index.posts || []), null, 2),
          },
        ],
      }
    }
    case 'radio://staff/global': {
      const staff = await getGlobalStaff()
      return {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(staff || [], null, 2),
          },
        ],
      }
    }
    default:
      throw new Error(`알 수 없는 리소스 URI입니다: ${uri}`)
  }
}

/**
 * 단일 JSON-RPC 2.0 MCP 요청을 처리합니다.
 * 알림(notification, id 없음)인 경우 null을 반환합니다.
 */
export async function handleMcpJsonRpcRequest(
  req: JsonRpcRequest
): Promise<JsonRpcResponse | null> {
  const isNotification = req.id === undefined

  if (!req || req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
    return {
      jsonrpc: '2.0',
      id: req?.id ?? null,
      error: { code: -32600, message: 'Invalid Request' },
    }
  }

  // Notifications
  if (req.method.startsWith('notifications/')) {
    return null
  }

  const id = req.id ?? null

  try {
    switch (req.method) {
      case 'initialize': {
        const clientVersion = req.params?.protocolVersion
        const protocolVersion =
          typeof clientVersion === 'string' && SUPPORTED_PROTOCOL_VERSIONS.includes(clientVersion)
            ? clientVersion
            : SUPPORTED_PROTOCOL_VERSIONS[0]

        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion,
            capabilities: {
              tools: { listChanged: false },
              resources: { subscribe: false, listChanged: false },
            },
            serverInfo: SERVER_INFO,
            instructions:
              'KBS 창원방송총국 라디오 업무 인수인계 시스템 MCP 서버입니다. 업무인계서, M/W 점검일지, 제작일정, 업무일정, 근무자 배정 및 자료실(GitHub·Supabase 대용량 첨부파일 포함)을 조회·검색·작성·수정할 수 있습니다.',
          },
        }
      }

      case 'ping':
        return { jsonrpc: '2.0', id, result: {} }

      case 'tools/list':
        return {
          jsonrpc: '2.0',
          id,
          result: { tools: MCP_TOOLS },
        }

      case 'tools/call': {
        const toolName = req.params?.name
        const toolArgs = req.params?.arguments || {}
        if (typeof toolName !== 'string' || !toolName) {
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32602, message: 'Invalid params: tool name is required' },
          }
        }
        try {
          const result = await executeTool(toolName, toolArgs)
          return { jsonrpc: '2.0', id, result }
        } catch (toolErr: any) {
          return {
            jsonrpc: '2.0',
            id,
            result: makeTextResult(`도구 실행 오류 (${toolName}): ${toolErr?.message || String(toolErr)}`, true),
          }
        }
      }

      case 'resources/list':
        return {
          jsonrpc: '2.0',
          id,
          result: { resources: MCP_RESOURCES },
        }

      case 'resources/read': {
        const uri = req.params?.uri
        if (typeof uri !== 'string' || !uri) {
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32602, message: 'Invalid params: uri is required' },
          }
        }
        const result = await readResource(uri)
        return { jsonrpc: '2.0', id, result }
      }

      default:
        if (isNotification) return null
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Method not found: ${req.method}` },
        }
    }
  } catch (err: any) {
    if (isNotification) return null
    return {
      jsonrpc: '2.0',
      id,
      error: {
        code: -32603,
        message: err?.message || 'Internal server error',
      },
    }
  }
}
