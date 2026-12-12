'use client'

import { useState, useCallback, useMemo, useEffect } from 'react'

// ───────────── 타입 ─────────────
export interface ChatHistoryItem {
  id: string;
  query: string;
  answer: string;
  dbSummary: string | null;
  timestamp: number;
}

const DEFAULT_MODEL = 'gpt-6-luna'

// ───────────── 메인 컴포넌트 ─────────────
export default function SearchTab() {
  const [query, setQuery] = useState('')

  // AI 검색 상태
  const [isSearching, setIsSearching] = useState(false)
  const [searchResult, setSearchResult] = useState<string | null>(null)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [dbSummary, setDbSummary] = useState<string | null>(null)

  // 대화 내역 상태
  const [chatHistory, setChatHistory] = useState<ChatHistoryItem[]>([])
  const [isHistoryOpen, setIsHistoryOpen] = useState(false)

  useEffect(() => {
    try {
      const saved = localStorage.getItem('factchat_history')
      if (saved) {
        setChatHistory(JSON.parse(saved))
      }
    } catch (e) {
      console.error('Failed to load chat history', e)
    }
  }, [])

  // DB & 자료실 컨텍스트 상태
  const [useDbContext, setUseDbContext] = useState(true)
  const [useArchiveContext, setUseArchiveContext] = useState(true)
  const [dbOptions, setDbOptions] = useState({
    useHandover: true,
    useMwInspection: true,
    useSchedule: true,
    useTask: true,
    useStaff: true,
  })
  // 날짜 범위: 기본 최근 7일
  const today = useMemo(() => new Date().toISOString().split('T')[0], [])
  const sevenDaysAgo = useMemo(() => {
    const d = new Date(); d.setDate(d.getDate() - 6)
    return d.toISOString().split('T')[0]
  }, [])
  const [dbFrom, setDbFrom] = useState(sevenDaysAgo)
  const [dbTo, setDbTo] = useState(today)

  // AI 검색 호출
  const handleSearch = useCallback(async (searchQuery: string = query) => {
    if (!searchQuery.trim()) return
    setIsSearching(true)
    setSearchError(null)
    setSearchResult(null)
    setDbSummary(null)
    try {
      const res = await fetch('/api/factchat/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: searchQuery.trim(),
          model: DEFAULT_MODEL,
          useFolderContext: false,
          useDbContext,
          useArchiveContext,
          dbContextOptions: useDbContext ? {
            ...dbOptions,
            from: dbFrom,
            to: dbTo,
          } : undefined,
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || '검색 실패')
      setSearchResult(data.answer)
      if (data.dbSummary) setDbSummary(data.dbSummary)

      // 성공 시 대화 내역에 저장
      const newHistoryItem: ChatHistoryItem = {
        id: Date.now().toString(),
        query: searchQuery.trim(),
        answer: data.answer,
        dbSummary: data.dbSummary || null,
        timestamp: Date.now(),
      }
      setChatHistory(prev => {
        const next = [newHistoryItem, ...prev].slice(0, 50)
        localStorage.setItem('factchat_history', JSON.stringify(next))
        return next
      })
    } catch (e: any) {
      setSearchError(e.message || '알 수 없는 오류가 발생했습니다.')
    } finally {
      setIsSearching(false)
    }
  }, [query, useDbContext, useArchiveContext, dbOptions, dbFrom, dbTo])

  return (
    <div className="bg-gradient-to-br from-blue-50/60 to-indigo-50/60 rounded-2xl shadow-md border border-gray-100 flex flex-col h-full overflow-hidden w-full relative">

      {/* ── 우측 상단: 대화 내역 버튼 ── */}
      <button 
        onClick={() => setIsHistoryOpen(true)}
        className="absolute top-6 right-6 flex items-center gap-2 px-3 py-1.5 bg-white border border-gray-200 shadow-sm rounded-lg text-sm font-semibold text-gray-600 hover:text-indigo-600 hover:border-indigo-200 transition-colors z-10"
      >
        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
        </svg>
        대화 내역 보기
      </button>

      {/* ── 사이드 서랍(Drawer): 대화 내역 ── */}
      {isHistoryOpen && (
        <div className="absolute inset-0 z-50 flex justify-end">
          <div className="absolute inset-0 bg-black/20 backdrop-blur-sm" onClick={() => setIsHistoryOpen(false)}></div>
          <div className="relative w-full max-w-sm h-full bg-white shadow-2xl flex flex-col animate-in slide-in-from-right duration-300">
            <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100">
              <h3 className="font-bold text-gray-800 text-lg flex items-center gap-2">
                <svg className="w-5 h-5 text-indigo-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
                과거 대화 내역
              </h3>
              <div className="flex items-center gap-2">
                <button 
                  onClick={() => {
                    if (confirm('모든 대화 내역을 삭제하시겠습니까?')) {
                      setChatHistory([])
                      localStorage.removeItem('factchat_history')
                    }
                  }}
                  className="p-1.5 text-gray-400 hover:text-red-500 hover:bg-red-50 rounded-lg transition"
                  title="전체 삭제"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                  </svg>
                </button>
                <button onClick={() => setIsHistoryOpen(false)} className="p-1.5 text-gray-400 hover:text-gray-700 hover:bg-gray-100 rounded-lg transition">
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              {chatHistory.length === 0 ? (
                <div className="text-center py-10 text-gray-400 text-sm">
                  저장된 대화 내역이 없습니다.
                </div>
              ) : (
                chatHistory.map(item => (
                  <div 
                    key={item.id}
                    onClick={() => {
                      setQuery(item.query)
                      setSearchResult(item.answer)
                      setDbSummary(item.dbSummary)
                      setIsHistoryOpen(false)
                    }}
                    className="p-3 border border-gray-100 rounded-xl cursor-pointer hover:border-indigo-300 hover:bg-indigo-50/30 transition group"
                  >
                    <div className="text-xs text-gray-400 mb-1">
                      {new Date(item.timestamp).toLocaleString('ko-KR')}
                    </div>
                    <div className="text-sm font-semibold text-gray-700 line-clamp-2 mb-1 group-hover:text-indigo-700">
                      {item.query}
                    </div>
                    <div className="text-xs text-gray-500 line-clamp-2">
                      {item.answer}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── 상단: 타이틀 + 검색창 ── */}
      <div className="flex flex-col items-center justify-center pt-14 pb-8 px-8 flex-shrink-0">
        <p className="text-sm font-semibold text-indigo-400 tracking-[0.2em] uppercase mb-5">
          KBS 창원 라디오 자료검색
        </p>

        {/* R 로고 + 메인 타이틀 인라인 */}
        <div className="flex items-center gap-3 mb-8">
          <div
            className="w-11 h-11 bg-gradient-to-br from-blue-500 to-indigo-600 rounded-xl flex items-center justify-center shadow-lg flex-shrink-0"
            style={{ animation: 'rLogoSparkle 2.4s ease-in-out infinite' }}
          >
            <span className="text-white font-black text-xl select-none">R</span>
          </div>
          <h2 className="text-3xl font-extrabold text-transparent bg-clip-text bg-gradient-to-r from-blue-700 to-indigo-700 tracking-tight">
            무엇을 도와드릴까요?
          </h2>
        </div>

        {/* 참고 옵션 */}
        <div className="w-full max-w-2xl mb-3 flex flex-col gap-2 px-1">
          {/* DB 컨텍스트 옵션 */}
          <div className="border border-indigo-100 rounded-xl bg-indigo-50/40 p-3">
            <label className="flex items-center gap-2 cursor-pointer group">
              <input
                type="checkbox"
                checked={useDbContext}
                onChange={e => setUseDbContext(e.target.checked)}
                disabled={isSearching}
                className="w-4 h-4 text-indigo-600 bg-white border-gray-300 rounded focus:ring-indigo-500 disabled:opacity-50 cursor-pointer"
              />
              <span className="text-sm font-bold text-indigo-700 group-hover:text-indigo-900 transition-colors">
                🗄️ DB 데이터 참고하기
              </span>
              <span className="text-[11px] text-indigo-400 font-medium">업무인계서 · 점검일지 등 DB를 AI가 읽습니다</span>
            </label>
            {useDbContext && (
              <div className="ml-6 mt-2 space-y-2">
                {/* 데이터 종류 체크박스 */}
                <div className="flex flex-wrap gap-2">
                  {([
                    { key: 'useHandover', label: '업무인계서' },
                    { key: 'useMwInspection', label: 'M/W 점검일지' },
                    { key: 'useSchedule', label: '제작일정' },
                    { key: 'useTask', label: '업무일정' },
                    { key: 'useStaff', label: '근무자' },
                  ] as { key: keyof typeof dbOptions; label: string }[]).map(({ key, label }) => (
                    <label key={key} className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={dbOptions[key]}
                        onChange={e => setDbOptions(prev => ({ ...prev, [key]: e.target.checked }))}
                        disabled={isSearching}
                        className="w-3.5 h-3.5 text-indigo-600 border-gray-300 rounded cursor-pointer"
                      />
                      <span className="text-xs font-semibold text-gray-600">{label}</span>
                    </label>
                  ))}
                </div>
                {/* 날짜 범위 */}
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs text-gray-500 font-medium">기간:</span>
                  <input
                    type="date"
                    value={dbFrom}
                    onChange={e => setDbFrom(e.target.value)}
                    disabled={isSearching}
                    className="text-xs border border-gray-200 rounded-lg px-2 py-1 outline-none focus:border-indigo-400 focus:ring-1 focus:ring-indigo-100 bg-white disabled:opacity-50"
                  />
                  <span className="text-xs text-gray-400">~</span>
                  <input
                    type="date"
                    value={dbTo}
                    onChange={e => setDbTo(e.target.value)}
                    disabled={isSearching}
                    className="text-xs border border-gray-200 rounded-lg px-2 py-1 outline-none focus:border-indigo-400 focus:ring-1 focus:ring-indigo-100 bg-white disabled:opacity-50"
                  />
                  <button
                    type="button"
                    onClick={() => { setDbFrom(sevenDaysAgo); setDbTo(today) }}
                    disabled={isSearching}
                    className="text-[11px] text-indigo-500 hover:text-indigo-700 font-semibold px-2 py-0.5 rounded border border-indigo-200 hover:bg-indigo-50 transition disabled:opacity-50"
                  >
                    최근 7일
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* 자료실 컨텍스트 옵션 */}
          <div className="border border-blue-100 rounded-xl bg-blue-50/40 p-3">
            <label className="flex items-center gap-2 cursor-pointer group flex-wrap">
              <input
                type="checkbox"
                checked={useArchiveContext}
                onChange={e => setUseArchiveContext(e.target.checked)}
                disabled={isSearching}
                className="w-4 h-4 text-blue-600 bg-white border-gray-300 rounded focus:ring-blue-500 disabled:opacity-50 cursor-pointer"
              />
              <span className="text-sm font-bold text-blue-700 group-hover:text-blue-900 transition-colors">
                📚 자료실 참고하기
              </span>
              <span className="text-[11px] text-blue-500 font-medium">
                자료실 게시글 · 첨부파일(GitHub · 대용량 DB) 내용을 전체 기간에서 AI가 읽습니다
              </span>
            </label>
          </div>
        </div>

        {/* 검색 입력창 */}
        <div className="w-full max-w-2xl relative shadow-[0_8px_30px_rgb(0,0,0,0.08)] rounded-[2rem] bg-white border border-gray-100 focus-within:ring-4 focus-within:ring-blue-500/20 focus-within:border-blue-400 transition-all duration-300 flex items-center pr-2 pl-2 py-1">
          <input
            type="text"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="질문을 입력하세요..."
            className="w-full py-4 px-5 rounded-2xl outline-none text-gray-800 text-lg placeholder-gray-400 bg-transparent font-medium"
            onKeyDown={e => e.key === 'Enter' && handleSearch()}
            disabled={isSearching}
          />
          <button 
            onClick={() => handleSearch()}
            disabled={isSearching || !query.trim()}
            className="bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white p-3.5 rounded-xl transition-all shrink-0 shadow-md hover:shadow-lg transform hover:-translate-y-0.5 flex items-center justify-center"
          >
            {isSearching ? (
              <svg className="w-6 h-6 animate-spin" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z" />
              </svg>
            ) : (
              <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M14 5l7 7m0 0l-7 7m7-7H3" />
              </svg>
            )}
          </button>
        </div>
      </div>

      {/* 구분선 */}
      <div className="mx-8 border-t border-blue-100 flex-shrink-0" />

      {/* ── 하단: AI 검색 결과 ── */}
      <div className="flex-1 overflow-y-auto px-8 py-6 space-y-6">

        {/* 검색 에러 */}
        {searchError && (
          <div className="bg-red-50 border border-red-200 rounded-2xl px-6 py-5 flex items-start gap-4">
            <svg className="w-6 h-6 text-red-500 flex-shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
            <div className="flex-1">
              <h4 className="text-sm font-bold text-red-800 mb-1">AI 검색 오류</h4>
              <p className="text-sm text-red-700">{searchError}</p>
            </div>
          </div>
        )}

        {/* 검색 결과 */}
        {searchResult && (
          <div className="bg-white rounded-3xl border border-indigo-100 shadow-sm p-8 relative overflow-hidden">
            <div className="absolute top-0 left-0 w-1.5 h-full bg-gradient-to-b from-blue-500 to-indigo-600" />
            <div className="flex items-center gap-3 mb-3">
              <div className="w-8 h-8 bg-indigo-50 rounded-lg flex items-center justify-center shadow-sm">
                <span className="text-indigo-600 text-lg">✨</span>
              </div>
              <h3 className="font-extrabold text-gray-800 text-lg">AI 답변</h3>
            </div>
            {dbSummary && (
              <div className="mb-4 flex items-center gap-2 flex-wrap">
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-indigo-50 border border-indigo-200 text-xs font-semibold text-indigo-700">
                  <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 7v10c0 2 1 3 3 3h10c2 0 3-1 3-3V7c0-2-1-3-3-3H7c-2 0-3 1-3 3z"/>
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6M9 8h6M9 16h4"/>
                  </svg>
                  {dbSummary}
                </span>
              </div>
            )}
            <div className="prose prose-sm max-w-none text-gray-700 leading-relaxed whitespace-pre-wrap">
              {searchResult}
            </div>
          </div>
        )}

      </div>

      <style jsx>{`
        @keyframes rLogoSparkle {
          0%, 100% { box-shadow: 0 0 0 0 rgba(99,102,241,0); opacity: 1; }
          40% { box-shadow: 0 0 16px 4px rgba(99,102,241,0.45); opacity: 0.88; }
          60% { box-shadow: 0 0 24px 8px rgba(59,130,246,0.35); opacity: 1; }
        }
      `}</style>
    </div>
  )
}
