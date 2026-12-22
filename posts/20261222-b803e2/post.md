# KBS 창원 라디오 업무 인수인계 시스템 — MCP 접속 매뉴얼

> ⚠️ **보안 주의**: 이 문서에는 실제 운영 서버에 접근할 수 있는 **API Key(읽기 + 쓰기 권한)**가 포함되어 있습니다. 외부 공유 및 GitHub 업로드를 금지해 주세요. (`.gitignore`에 제외 처리되어 있습니다.)

---

## 1. 기본 접속 정보

| 항목 | 값 |
| --- | --- |
| **서버 이름** | `kbs-changwon-radio-handover` |
| **운영(Vercel) URL** | `https://radio-handover.vercel.app/api/mcp` |
| **로컬 개발 URL** | `http://localhost:3000/api/mcp` |
| **전송 방식 (Transport)** | Streamable HTTP (`POST`, JSON-RPC 2.0) |
| **지원 프로토콜 버전** | `2025-03-26`, `2024-11-05` |
| **권한 범위** | 읽기 + 쓰기 (DB 전체 + 자료실 GitHub/Supabase 대용량 파일) |
| **API Key (`MCP_API_KEY`)** | `kbs_mcp_f085bb4e63e8aaf78cbef281ca67cf9450415f7524462e61` |
| **인증 헤더 (택 1)** | `Authorization: Bearer kbs_mcp_f085bb4e63e8aaf78cbef281ca67cf9450415f7524462e61` <br> 또는 `x-api-key: kbs_mcp_f085bb4e63e8aaf78cbef281ca67cf9450415f7524462e61` |

---

## 2. 클라이언트별 설정 방법

### 2-1. Antigravity / Cursor / Windsurf 등 (Streamable HTTP 지원)

설정 파일(`mcp_config.json` 또는 `.cursor/mcp.json`)에 아래 내용을 추가합니다.

```json
{
  "mcpServers": {
    "kbs-radio-handover": {
      "url": "https://radio-handover.vercel.app/api/mcp",
      "headers": {
        "Authorization": "Bearer kbs_mcp_f085bb4e63e8aaf78cbef281ca67cf9450415f7524462e61"
      }
    }
  }
}
```

### 2-2. Claude Desktop (`mcp-remote` 사용)

Claude Desktop 설정 파일 경로:
- **macOS**: `~/Library/Application Support/Claude/claude_desktop_config.json`
- **Windows**: `%APPDATA%\Claude\claude_desktop_config.json`

*(Node.js가 설치되어 있어야 합니다.)*

```json
{
  "mcpServers": {
    "kbs-radio-handover": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "https://radio-handover.vercel.app/api/mcp",
        "--header",
        "Authorization: Bearer kbs_mcp_f085bb4e63e8aaf78cbef281ca67cf9450415f7524462e61"
      ]
    }
  }
}
```

설정 저장 후 Claude Desktop을 완전히 종료했다가 다시 실행합니다.

### 2-3. Claude Code (CLI)

터미널에서 아래 한 줄을 실행합니다.

```bash
claude mcp add --transport http kbs-radio-handover https://radio-handover.vercel.app/api/mcp \
  --header "Authorization: Bearer kbs_mcp_f085bb4e63e8aaf78cbef281ca67cf9450415f7524462e61"
```

### 2-4. 웹 기반 MCP 클라이언트 / 커스텀 커넥터 (URL + Header 입력형)

- **Server URL**: `https://radio-handover.vercel.app/api/mcp`
- **Authentication**: Custom Header / Bearer Token
  - Header Name: `Authorization`
  - Header Value: `Bearer kbs_mcp_f085bb4e63e8aaf78cbef281ca67cf9450415f7524462e61`
  - *(또는 Header Name: `x-api-key`, Header Value: `kbs_mcp_f085bb4e63e8aaf78cbef281ca67cf9450415f7524462e61`)*

---

## 3. 연결 테스트 (`curl`)

### 3-1. 서버 상태 확인 (`GET`)

```bash
curl -s https://radio-handover.vercel.app/api/mcp \
  -H "Authorization: Bearer kbs_mcp_f085bb4e63e8aaf78cbef281ca67cf9450415f7524462e61"
```

### 3-2. MCP `initialize` 핸드셰이크 (`POST`)

```bash
curl -s -X POST https://radio-handover.vercel.app/api/mcp \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer kbs_mcp_f085bb4e63e8aaf78cbef281ca67cf9450415f7524462e61" \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "initialize",
    "params": {
      "protocolVersion": "2025-03-26",
      "capabilities": {},
      "clientInfo": { "name": "curl-test", "version": "1.0.0" }
    }
  }'
```

### 3-3. 도구 목록 조회 (`tools/list`)

```bash
curl -s -X POST https://radio-handover.vercel.app/api/mcp \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer kbs_mcp_f085bb4e63e8aaf78cbef281ca67cf9450415f7524462e61" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
```

### 3-4. 도구 호출 예시 (`tools/call` — 자료실 목록 조회)

```bash
curl -s -X POST https://radio-handover.vercel.app/api/mcp \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer kbs_mcp_f085bb4e63e8aaf78cbef281ca67cf9450415f7524462e61" \
  -d '{
    "jsonrpc": "2.0",
    "id": 3,
    "method": "tools/call",
    "params": {
      "name": "list_archive_posts",
      "arguments": {}
    }
  }'
```

---

## 4. 제공되는 MCP 도구 목록 (총 19개)

### 통합 조회 / 검색
| 도구명 | 구분 | 주요 파라미터 | 설명 |
| --- | --- | --- | --- |
| `get_overview` | 읽기 | `from?`, `to?`, `useHandover?`, `useMwInspection?`, `useSchedule?`, `useTask?`, `useStaff?` | 지정 기간(기본 최근 7일)의 DB 데이터 전체 요약 조회 |
| `search_archive` | 읽기 | `query` *(필수)* | 자료실 게시글 본문 + 첨부파일(GitHub 일반 + Supabase 대용량: PDF, PPTX, XLSX, DOCX, HWPX 등) 키워드 검색 및 텍스트 추출 |

### 업무인계서
| 도구명 | 구분 | 주요 파라미터 | 설명 |
| --- | --- | --- | --- |
| `list_handover_dates` | 읽기 | `month?` (`YYYY-MM`) | 저장된 업무인계서 날짜 목록 또는 월별 요약 목록 조회 |
| `get_handover` | 읽기 | `date` (`YYYY-MM-DD`), `includeSignatureDataUrl?` | 특정 날짜 업무인계서 전체 조회 (기본은 서명 Data URL 생략) |
| `upsert_handover` | 쓰기 | `date`, `근무자?`, `결재자?`, `현업주요사항?`, `특이사항?`, `rStudio?`, `rMCR?`, `afs?` | 업무인계서 생성/수정 (기존 데이터·서명 유지하며 전달 필드만 병합) |
| `delete_handover` | 쓰기 | `date` (`YYYY-MM-DD`) | 특정 날짜 업무인계서 삭제 |

### M/W 점검일지
| 도구명 | 구분 | 주요 파라미터 | 설명 |
| --- | --- | --- | --- |
| `get_mw_inspection` | 읽기 | `date?` (`YYYY-MM-DD`) 또는 `year`, `month` | 특정 날짜 M/W 점검일지 조회 또는 월별 점검 완료 날짜 목록 조회 |
| `upsert_mw_inspection` | 쓰기 | `date`, `data` | 특정 날짜 M/W 점검일지 등록/부분 수정 |

### 제작일정
| 도구명 | 구분 | 주요 파라미터 | 설명 |
| --- | --- | --- | --- |
| `get_schedule` | 읽기 | `date?` (`YYYY-MM-DD`) | 특정 날짜 제작일정(주간+일일 병합, 완료/취소 반영) 조회, 생략 시 주간 고정 편성표 조회 |
| `upsert_daily_schedule` | 쓰기 | `date`, `1R?`, `2R?`, `MFM?`, `canceledWeeklyIds?`, `completedProgramIds?` | 특정 날짜 일일 제작일정 저장/수정 |

### 업무일정
| 도구명 | 구분 | 주요 파라미터 | 설명 |
| --- | --- | --- | --- |
| `get_tasks` | 읽기 | `date?` (`YYYY-MM-DD`) | 특정 날짜 업무일정(주간+일일 병합, 완료/취소 반영) 조회, 생략 시 주간 고정 업무 조회 |
| `upsert_daily_tasks` | 쓰기 | `date`, `tasks?`, `canceledWeeklyIds?`, `completedTaskIds?` | 특정 날짜 일일 업무일정 저장/수정 |

### 근무자
| 도구명 | 구분 | 주요 파라미터 | 설명 |
| --- | --- | --- | --- |
| `get_staff` | 읽기 | `date?` (`YYYY-MM-DD`) | 전역 근무자 명단 및 특정 날짜 근무자 배정 조회 |
| `upsert_daily_staff` | 쓰기 | `date`, `assignments` | 특정 날짜 근무자 배정 등록/수정 |

### 자료실 (GitHub + Supabase Storage)
| 도구명 | 구분 | 주요 파라미터 | 설명 |
| --- | --- | --- | --- |
| `list_archive_posts` | 읽기 | `query?`, `forceRefresh?` | 자료실 게시글 목록 조회 (제목/작성자/첨부파일명 검색 지원) |
| `get_archive_post` | 읽기 | `id`, `extractAttachments?` *(기본 `true`)* | 게시글 상세 본문 + GitHub/Supabase 대용량 첨부파일 텍스트 추출 |
| `create_archive_post` | 쓰기 | `title`, `content`, `author?`, `isNotice?` | 자료실 새 게시글 작성 |
| `update_archive_post` | 쓰기 | `id`, `title?`, `content?`, `author?`, `isNotice?` | 기존 게시글 수정 (기존 첨부파일·이미지 자동 보존) |
| `delete_archive_post` | 쓰기 | `id` | 게시글 및 연결된 첨부파일(GitHub + Supabase) 삭제 |

---

## 5. 제공되는 MCP 리소스 (3개)

| URI | 형식 | 설명 |
| --- | --- | --- |
| `radio://summary/recent` | `text/plain` | 최근 7일간의 DB 통합 업무 요약 |
| `radio://archive/index` | `application/json` | 자료실 전체 게시글 메타데이터 목록 |
| `radio://staff/global` | `application/json` | 전역 근무자 명단 |

---

## 6. 키 재발급 및 트러블슈팅

### API Key 교체 방법
1. 새 랜덤 키를 생성합니다 (`openssl rand -hex 24` 등).
2. **Vercel 대시보드** → `radio-handover` 프로젝트 → **Settings → Environment Variables** → `MCP_API_KEY` 값을 수정합니다.
3. **Deployments**에서 최신 배포를 **Redeploy**합니다.
4. 로컬 개발 환경의 `.env.local` 및 외부 MCP 클라이언트 설정 파일의 키도 함께 업데이트합니다.

### 자주 발생하는 오류
- **`401 Unauthorized`**: `Authorization: Bearer <키>` 또는 `x-api-key` 헤더가 누락되었거나 키 값이 일치하지 않습니다. `Bearer ` 뒤 공백이 정확히 한 칸인지 확인하세요.
- **`503 Service Unavailable`**: 서버 환경변수 `MCP_API_KEY`가 설정되지 않았습니다. Vercel Environment Variables를 확인하세요.
- **자료실 첨부파일 추출이 느릴 때**: 최초 호출 시 Supabase 대용량 파일(최대 50MB)을 다운로드·파싱하느라 10~20초 걸릴 수 있으며, 이후 1시간 동안은 서버 캐시로 빠르게 응답합니다. 스캔된 이미지 PDF나 구형 `.hwp`/`.doc`/`.ppt` 파일은 텍스트 추출이 제한됩니다.