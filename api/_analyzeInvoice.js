import { z } from 'zod'
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod'
import { parseWithRetry } from './_anthropicClient.js'

const InvoiceSchema = z.object({
  vendor: z.string().nullable().describe('거래처명(공급자명)'),
  date: z.string().nullable().describe('입고일. YYYY-MM-DD 형식, 연도를 알 수 없으면 null'),
  statementBalance: z
    .number()
    .nullable()
    .describe(
      '명세표에 "전잔액", "전일잔고", "전잔고", "전잔금", "미수금"처럼 이번 거래(당일 입고분)를 반영하기 전, ' +
        '그 이전까지 쌓여있던 이월 잔액으로 적힌 값. 당일 거래 금액은 포함하지 않은 값입니다. ' +
        '"전잔금 + 당일합계 = 총잔금(현잔액)" 형태의 표라면 맨 왼쪽(더하기 전) 값이 이것입니다. 이런 값이 표에 없으면 null.',
    ),
  totalAmount: z
    .number()
    .nullable()
    .describe(
      '이번 거래(당일 입고분) 자체의 총 금액. "당일합계", "출고금액", "출고액", "합계", "공급가액 합계" 등으로 표시됩니다. ' +
        'statementBalance(당일 입고 전 이월 잔액)나 currentBalance(당일 입고 반영 후 최종 잔액)와는 다른, ' +
        '이번 거래만의 합계이니 혼동하지 마세요. 이번 거래 총액이 표에 따로 적혀있지 않으면 null.',
    ),
  currentBalance: z
    .number()
    .nullable()
    .describe(
      '명세표에 "현잔액", "현잔고", "총잔금", "잔금", "총잔액", "총미수금"처럼 이번 거래(당일 입고분)까지 다 반영한 ' +
        '뒤의 최종 누적 잔액으로 적힌 값. "전잔금 + 당일합계 = 총잔금(현잔액)" 형태의 표라면 맨 오른쪽(더한 후, 등호 뒤) ' +
        '값이 이것입니다. statementBalance + totalAmount와 같은 값인 경우가 많습니다. 이런 값이 표에 따로 없으면 null.',
    ),
  previousDayPayment: z
    .number()
    .nullable()
    .describe(
      '명세표 하단에 "전일입금", "입금액", "전일입금액"처럼 전날(또는 지난 명세표 이후) 받은 입금액이 따로 적힌 값. ' +
        '"전잔액 + 당일합계 − 전일입금 = 현잔액" 관계입니다. 칸이 없거나 비어 있으면 null.',
    ),
  items: z
    .array(
      z.object({
        name: z.string().describe('물품명'),
        quantity: z.number().nullable().describe('수량'),
        unitPrice: z.number().nullable().describe('단가(원)'),
        unit: z
          .enum(['g', 'kg', 'ea', 'box', 'other'])
          .nullable()
          .describe(
            '단가가 무엇을 기준으로 매겨졌는지. g=그램당, kg=킬로그램당, ea=개(마리/봉지 등 낱개)당, box=박스(상자) 단위당, ' +
              'other=그 외. 알 수 없으면 null',
          ),
        amount: z
          .number()
          .nullable()
          .describe(
            '금액(원). 한 행에 "공급가(공급가액)", "부가세(세액)", "금액(합계)" 칸이 모두 있으면 맨 오른쪽 최종 ' +
              '"금액" 칸(공급가 + 부가세) 값. "공급가"와 "세액" 칸만 있고 최종 금액 칸이 없으면 공급가 값.',
          ),
        vat: z
          .number()
          .nullable()
          .describe(
            '이 품목 행에 "부가세", "세액", "부가가치세"처럼 따로 적힌 부가세 금액. 공급가액(금액)과 합쳐서 이미 ' +
              '적혀있거나 표에 부가세 칸 자체가 없으면 null.',
          ),
      }),
    )
    .describe('명세표에 적힌 각 품목 행'),
})

const PROMPT = `이 이미지는 한국 식당에 납품된 거래명세표(또는 세금계산서) 사진입니다.
인쇄된 정형 양식일 수도 있고 손으로 쓴 명세표일 수도 있습니다. 손글씨도 최대한 정확히 읽어주세요.

표에서 다음을 추출하세요:
- 거래처명(공급자 상호명)
- 날짜 (있다면 YYYY-MM-DD 형식으로, 연도가 불확실하면 null)
- 전잔액/전일잔고/전잔고/전잔금/미수금 (당일 입고분을 반영하기 전, 그 이전까지의 이월 잔액)
- 이번 거래 자체의 총 금액 — "당일합계", "출고금액", "출고액", "합계", "공급가액 합계" 등 (위 전잔액과도, 아래 현잔액과도 다른 값입니다)
- 현잔액/현잔고/총잔금/잔금/총잔액/총미수금 (당일 입고분까지 다 반영한 최종 누적 잔액)
- 전일입금/입금액 (전잔액에서 빼야 현잔액이 되는, 지난번 이후 받은 입금액. 비어 있으면 null)
- 각 품목의: 물품명, 수량, 단가, 단위, 금액, 부가세(따로 적혀있으면)

표 하단에 "전잔금 + 당일합계 = 합계(총잔금)" 형태로 세 값이 나란히 있는 경우가 많습니다. 이때 등호(=) 앞쪽 첫 번째 값이
전잔액, 가운데(더하는) 값이 당일 거래 총액, 등호 뒤 결과값이 현잔액입니다. 셋 중 표에 없는 값은 억지로 채우지 말고 null로 두세요.

규칙:
- 숫자에서 쉼표(,)와 원(₩) 기호는 제거하고 숫자만 반환하세요.
- 수량·단가·금액 중 읽을 수 없는 값은 null로 두세요. 단, 세 값 중 두 개를 정확히 읽었고 나머지 하나가 "수량 × 단가 = 금액" 관계로 명확히 계산되면 채워서 반환하세요.
- 단위(unit)는 단가가 무엇 기준인지를 나타냅니다. 예: "13,500원/kg"이면 kg, "돼지고기 1kg 13,500원"처럼 수량 단위가 kg면 kg, "계란 30개 12,000원"처럼 개수 기준이면 ea, "10박스" 처럼 박스 단위면 box, 그램 기준이면 g. 명확하지 않으면 null로 두세요.
- 부가세(vat)는 그 품목 행에 부가세 금액이 별도 칸으로 적혀 있을 때만 채우고, 그런 칸 자체가 없으면 null로 두세요.
- 품목 행에 "공급가(공급가액)", "부가세(세액)", "금액(합계)" 칸이 모두 있는 명세표는, 금액(amount)에 "공급가"가 아니라
  맨 오른쪽 최종 "금액" 칸(공급가 + 부가세) 값을 넣으세요. 예: 공급가 17,273 · 부가세 1,727 · 금액 19,000이면 amount=19000, vat=1727.
  부가세가 없는(면세) 품목은 공급가와 금액이 같습니다. 최종 금액 칸 없이 "공급가"와 "세액" 칸만 있는 명세표는 공급가를 금액으로 넣으세요.
- "미수금", "전잔액", "전잔금", "이월금", "현잔액", "총잔금"처럼 잔액을 적은 행은 품목 표 안에 있어도 물건이 아니므로 items에 넣지 말고
  전잔액/현잔액으로만 반환하세요. 당일 거래 총액에도 이 잔액을 더하지 마세요.
- 품목명은 원문 그대로 옮기되 불필요한 공백만 정리하세요.
- 표에 없는 값을 추측해서 만들어내지 마세요.`

export async function analyzeInvoiceImage({ base64, mediaType }) {
  const response = await parseWithRetry({
    model: 'claude-opus-5',
    max_tokens: 4096,
    output_config: {
      format: zodOutputFormat(InvoiceSchema),
      effort: 'medium',
    },
    messages: [
      {
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: mediaType, data: base64 } },
          { type: 'text', text: PROMPT },
        ],
      },
    ],
  })

  if (response.stop_reason === 'refusal') {
    throw new Error('이미지 분석이 거부되었습니다. 다른 사진으로 다시 시도해주세요.')
  }

  if (!response.parsed_output) {
    throw new Error('명세표에서 정보를 추출하지 못했습니다. 사진을 더 선명하게 찍어 다시 시도해주세요.')
  }

  return response.parsed_output
}
