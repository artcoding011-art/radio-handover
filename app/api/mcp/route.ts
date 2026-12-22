import crypto from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { handleMcpJsonRpcRequest, JsonRpcRequest, JsonRpcResponse } from '@/lib/mcpServer'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers':
    'Content-Type, Accept, Authorization, x-api-key, mcp-session-id, mcp-protocol-version',
  'Access-Control-Expose-Headers': 'mcp-session-id, mcp-protocol-version',
}

function safeCompareSecret(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf-8')
  const b = Buffer.from(expected, 'utf-8')
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

function verifyMcpAuth(req: NextRequest): NextResponse | null {
  const expectedKey = process.env.MCP_API_KEY?.trim()
  if (!expectedKey) {
    return NextResponse.json(
      {
        jsonrpc: '2.0',
        id: null,
        error: {
          code: -32000,
          message: '서버에 MCP_API_KEY 환경변수가 설정되지 않았습니다.',
        },
      },
      { status: 503, headers: CORS_HEADERS }
    )
  }

  const authHeader = req.headers.get('authorization') || ''
  const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : ''
  const xApiKey = (req.headers.get('x-api-key') || '').trim()
  const providedKey = bearerToken || xApiKey

  if (!providedKey || !safeCompareSecret(providedKey, expectedKey)) {
    return NextResponse.json(
      {
        jsonrpc: '2.0',
        id: null,
        error: {
          code: -32001,
          message: 'Unauthorized: 유효한 MCP API Key(Authorization: Bearer <key> 또는 x-api-key)가 필요합니다.',
        },
      },
      {
        status: 401,
        headers: {
          ...CORS_HEADERS,
          'WWW-Authenticate': 'Bearer realm="kbs-radio-mcp"',
        },
      }
    )
  }

  return null
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS })
}

export async function GET(req: NextRequest) {
  const authError = verifyMcpAuth(req)
  if (authError) return authError

  // Streamable HTTP 사양: 서버 발신 SSE 스트림 미지원 시 405 반환
  const accept = req.headers.get('accept') || ''
  if (accept.includes('text/event-stream')) {
    return new NextResponse(null, {
      status: 405,
      headers: { ...CORS_HEADERS, Allow: 'POST, DELETE, OPTIONS' },
    })
  }

  return NextResponse.json(
    {
      status: 'ok',
      server: 'kbs-changwon-radio-handover',
      transport: 'streamable-http',
      protocolVersions: ['2025-03-26', '2024-11-05'],
    },
    { status: 200, headers: CORS_HEADERS }
  )
}

export async function DELETE(req: NextRequest) {
  const authError = verifyMcpAuth(req)
  if (authError) return authError
  return new NextResponse(null, { status: 200, headers: CORS_HEADERS })
}

export async function POST(req: NextRequest) {
  const authError = verifyMcpAuth(req)
  if (authError) return authError

  let body: any
  try {
    body = await req.json()
  } catch {
    return NextResponse.json(
      {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error: 유효한 JSON 본문이 필요합니다.' },
      },
      { status: 400, headers: CORS_HEADERS }
    )
  }

  // Batch 요청 지원
  if (Array.isArray(body)) {
    if (body.length === 0) {
      return NextResponse.json(
        {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32600, message: 'Invalid Request: 빈 배치 배열입니다.' },
        },
        { status: 400, headers: CORS_HEADERS }
      )
    }

    const results = await Promise.all(
      body.map((item: JsonRpcRequest) => handleMcpJsonRpcRequest(item))
    )
    const responses = results.filter((r): r is JsonRpcResponse => r !== null)

    if (responses.length === 0) {
      return new NextResponse(null, { status: 202, headers: CORS_HEADERS })
    }

    return NextResponse.json(responses, {
      status: 200,
      headers: {
        ...CORS_HEADERS,
        'Content-Type': 'application/json',
      },
    })
  }

  // 단일 요청
  const response = await handleMcpJsonRpcRequest(body as JsonRpcRequest)
  if (response === null) {
    return new NextResponse(null, { status: 202, headers: CORS_HEADERS })
  }

  return NextResponse.json(response, {
    status: 200,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/json',
    },
  })
}
