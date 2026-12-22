import type { StageCategoryFilter, TypeCallParamsV3, TypeFilterV3 } from '../../../types/http'
import type { LoggerInterface } from '../../../types/logger'
import type { WalkBoundsOptions } from '../_walk-bounds'
import type { KeysetPaginateStrategy } from './_keyset-paginate'
import { assertArrayFilter } from './_keyset-paginate'
import { CURSOR_STALLED_HINT_LIST } from '../_cursor-stalled'
import { SdkError } from '../../sdk-error'

const dealStagesMethod = 'crm.deal.category.stage.list'

type StageMethod = typeof dealStagesMethod | `crm.smartprocess${number}.category.stage.list`
type ListParams = Omit<TypeCallParamsV3, 'pagination' | 'order' | 'filter'>

export type ListOptionsV3 = WalkBoundsOptions & {
  /** Numeric response field for keyset pagination. Defaults to id. */
  idKey?: string
  /** Request field for keyset sorting and filtering. Defaults to idKey. */
  cursorIdKey?: string
  /** Trace identifier forwarded to each request. */
  requestId?: string
  /** Requested page size. Defaults to 50. */
  limit?: number
} & (
  | { method: typeof dealStagesMethod, customKeyForResult?: string, params?: ListParams & { filter?: StageCategoryFilter | TypeFilterV3 } }
  | { method: StageMethod, customKeyForResult?: string, params: ListParams & { filter: StageCategoryFilter | TypeFilterV3 } }
  | { method: string, customKeyForResult: string, params?: ListParams & { filter?: TypeFilterV3 } }
)

function categoryFilter(method: string, filter: unknown): StageCategoryFilter {
  if (filter === undefined && method === dealStagesMethod) {
    return ['categoryId', '=', 0]
  }

  // Accept the usual single-condition list at the SDK boundary. The endpoint
  // requires a flat equality triple and cannot combine multiple conditions.
  const condition = Array.isArray(filter) && filter.length === 1 ? filter[0] : filter
  if (Array.isArray(condition) && condition[0] === 'categoryId') {
    const value = condition.length === 2 ? condition[1] : condition[2]
    const equality = condition.length === 2 || (condition.length === 3 && condition[1] === '=')
    if (equality && Number.isSafeInteger(value) && value >= 0) {
      return ['categoryId', '=', value]
    }
  }
  throw new SdkError({
    code: 'JSSDK_ACTION_INVALID_STAGE_FILTER',
    description: 'Stage lists require one filter condition: [\'categoryId\', \'=\', categoryId] with a non-negative integer.',
    status: 400
  })
}

export function listPagination(
  options: ListOptionsV3,
  actionLabel: 'fetchList.make' | 'callList.make',
  logger: LoggerInterface
): KeysetPaginateStrategy {
  const { method, requestId, maxPages, signal } = options
  const limit = options.limit ?? 50
  const { order, filter, ...params } = options.params ?? {}
  const stages = /^crm\.(?:deal|smartprocess\d+)\.category\.stage\.list$/.test(method)
  if (order) {
    logger.warning(stages
      ? `${actionLabel}: stages are returned in pipeline order; the supplied order is ignored.`
      : `${actionLabel}: user-provided \`order\` parameter is ignored because cursor-based pagination requires ordering by cursorIdKey. Use \`filter\` to narrow results instead.`).catch(() => {})
  }
  const common = {
    method, requestId, maxPages, signal, actionLabel,
    errorLabel: actionLabel === 'callList.make' ? 'callFastListMethod' : actionLabel,
    initialCursor: 0,
    cursorDirection: 'ASC' as const
  }
  if (stages) {
    const category = categoryFilter(method, filter)
    const seen = new Set<string>()
    return {
      ...common,
      customKeyForResult: options.customKeyForResult ?? 'items',
      buildParams: offset => ({ ...params, filter: category, pagination: { limit, offset: Number(offset) } }),
      // An offset always increases locally. Only the returned stage IDs can
      // tell us whether the server honoured it, even across non-adjacent pages.
      checkPage(rows) {
        for (const row of rows) {
          const stageId = (row as { stageId?: unknown })?.stageId
          if (typeof stageId !== 'string' || stageId.length === 0) {
            throw new SdkError({
              code: 'JSSDK_ACTION_INVALID_STAGE_ID',
              description: `${actionLabel}: a stage is missing a non-empty string stageId. Pagination cannot verify progress.`,
              status: 500
            })
          }
          if (seen.has(stageId)) {
            throw new SdkError({
              code: 'JSSDK_ACTION_CURSOR_STALLED',
              description: `${actionLabel}: a stage was repeated. Check that the server honours pagination.offset.`,
              status: 500
            })
          }
          seen.add(stageId)
        }
      },
      readNextCursor: (_, rowsRead) => rowsRead,
      noCursorWarning: 'Stage pagination requires a row count.',
      stalledCursorHint: 'Check that the server honours pagination.offset.'
    }
  }

  assertArrayFilter(filter, actionLabel)
  const idKey = options.idKey ?? 'id'
  const cursorIdKey = options.cursorIdKey ?? idKey
  const conditions = [...(filter ?? [])]
  return {
    ...common,
    customKeyForResult: options.customKeyForResult ?? null,
    buildParams: cursor => ({
      ...params,
      order: { [cursorIdKey]: 'ASC' },
      filter: [...conditions, [cursorIdKey, '>', cursor]],
      pagination: { page: 0, limit }
    }),
    readNextCursor: (lastItem) => {
      const value = Number.parseInt(lastItem[idKey], 10)
      return Number.isFinite(value) ? value : null
    },
    noCursorWarning: `${actionLabel}: pagination stops here — no numeric id could be read from the returned items via idKey "${idKey}". Make sure idKey matches the id field in the response; if the sortable field name differs from it, also set cursorIdKey (e.g. idKey: 'id', cursorIdKey: 'ID').`,
    stalledCursorHint: CURSOR_STALLED_HINT_LIST
  }
}
