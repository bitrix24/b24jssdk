import type { TypeB24 } from '../../../types/b24'
import type { LoggerInterface } from '../../../types/logger'
import type { TypeCallParams, TypeFilterV3 } from '../../../types/http'
import type { AjaxResult } from '../../http/ajax-result'
import { SdkError } from '../../sdk-error'
import { assertNotAborted, maxPagesExceededError, resolveMaxPages } from '../_walk-bounds'
import { cursorStalledError, cursorWentBackwardsError } from '../_cursor-stalled'
import { cursorProgressed } from '../_cursor-progress'
import type { CursorDirection } from '../_cursor-progress'

/**
 * Reject a non-array `filter` for the emulated-keyset list actions.
 *
 * `TypeCallParamsV3.filter` accepts the v3 array of triples AND the v2 object
 * dialect, kept for backward compatibility, and that union is right for a plain
 * `call`, which forwards the filter untouched. It is wrong for `callList` /
 * `fetchList`: those append `[cursorIdKey, '>', cursor]` to the same filter on
 * every page, so an array is not a preference, it is the only shape the
 * mechanism can extend. Passing the object form used to throw `filter is not
 * iterable` from a spread, one page into the walk.
 *
 * Both action option types already narrow `filter` to {@link TypeFilterV3}, so
 * for a TypeScript caller the `asserts` signature adds nothing the parameter
 * type has not already done. It exists for the callers the types cannot reach:
 * JavaScript, and anyone who wrote `params as any`.
 *
 * `callTail` / `fetchTail` do **not** use this one — see {@link assertTailFilter}.
 * They forward `filter` untouched, so the shapes they can accept are decided by
 * the portal rather than by this mechanism.
 *
 * @throws {SdkError} `JSSDK_ACTION_V3_LIST_FILTER_NOT_ARRAY`
 */
export function assertArrayFilter(
  filter: unknown,
  action: string
): asserts filter is undefined | TypeFilterV3 {
  if (filter === undefined || Array.isArray(filter)) {
    return
  }

  // Static text plus the caller-supplied `action` label only. Never interpolate
  // the filter, or any other caller value, into an SdkError description: unlike
  // AjaxError, SdkError does NOT run its message through
  // `redactSensitiveParams`, and a filter legitimately carries user data — the
  // email or phone number being searched for.
  throw new SdkError({
    code: 'JSSDK_ACTION_V3_LIST_FILTER_NOT_ARRAY',
    description: isPortalFilterGroup(filter)
      ? `${action}: \`filter\` must be an array here. A logic group is a valid v3 filter — the portal accepts one on its own — but this action appends its page condition to \`filter\` on every request, and only an array can be extended. Wrap it: filter: [FilterV3.or(...)].`
      : `${action}: \`filter\` must be the restApi:v3 array form, e.g. [['id', '>', 100]] or FilterV3.build(...). `
        + `The restApi:v2 object dialect ({ '>id': 100 }) is not accepted by the portal: a filter element carrying none of type/logic/conditions/negative is read positionally, so a map keyed by an operator prefix matches no condition it knows.`,
    status: 500
  })
}

/**
 * The keys `FilterStructure::fillStructure()` looks for before it falls through
 * to positional parsing.
 */
const PORTAL_GROUP_KEYS = ['type', 'logic', 'conditions', 'negative'] as const

/**
 * Would the portal read this object as a **group** rather than positionally?
 *
 * Deliberately not `isGroup` from `tools/filter-v3.ts`, which asks a different
 * question: that one validates what the *builder* produces and so requires
 * `conditions`. This one predicts what the *portal* will do, and the portal
 * checks all four of `type` / `logic` / `conditions` / `negative` — any one of
 * them takes the group branch. Testing only `conditions` would make the guard
 * stricter than the server it is standing in for, and reject `{ type: … }`,
 * which the portal accepts. A false rejection is worse than the round trip this
 * guard saves, because there is no way for the caller to get past it.
 */
function isPortalFilterGroup(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }

  return PORTAL_GROUP_KEYS.some(key => key in value)
}

/**
 * Does `filter` mention `field` anywhere — including inside a logic group?
 *
 * The tail walkers warn when the cursor field also appears in `filter`, because
 * the server orders and pages by it and rejects a filter on the same field.
 * That check used to be written inline as "a top-level array containing a
 * triple whose first element is the field", which stopped seeing anything the
 * moment a bare group became a legal filter — and had never seen a group nested
 * inside the array form either. Both are exactly where a caller puts a
 * condition once they reach for `FilterV3.or()`.
 *
 * Two bounds, because a filter is ordinary JavaScript rather than parsed JSON
 * and so can be shaped in ways `JSON.parse` could never produce. They answer
 * different questions and neither replaces the other:
 *
 * - **`depth`** stops a legitimately deep nesting. The limit is far past any
 *   filter anyone writes; reaching it means the shape is pathological, and
 *   answering "no" there is right — the caller loses a warning, not a request.
 * - **`seen`** stops the same node being explored twice over. Depth alone bounds
 *   the distance the walk travels, not the work it does, and those come apart as
 *   soon as one node is reachable by two edges: `const a = []; a.push(a, a)`
 *   gives `T(d) = 1 + 2·T(d − 1)`, and a plain DAG built without any cycle at all
 *   — `let n = [['x', '=', 1]]; for (let i = 0; i < 32; i++) n = [n, n]` — does
 *   the same. Measured at the shipped depth of 32, the two-edge cycle took
 *   **85 seconds** of blocked event loop inside a check whose only output is a
 *   warning. With `seen` it returns immediately.
 *
 * `seen` records **the depth each node was explored with**, not merely that it
 * was seen, and a cached `false` is trusted only when that visit had at least as
 * much budget as this one. The distinction is the whole correctness of the memo,
 * because a `false` means one of two different things: "this subtree does not
 * mention the field", or "the budget ran out before we could tell". Storing them
 * as one answer loses a real `true`, and not only in a corner:
 *
 * ```js
 * const a = [['x', '=', 1]]
 * let chain = a
 * for (let i = 0; i < 30; i++) { chain = [chain] }
 * filterMentionsField([chain, a], 'x') // must be true
 * ```
 *
 * The long path reaches `a` with one level of budget left, cannot look inside it
 * and answers `false`; the short path meets `a` again with 31 levels to spare. A
 * memo that recorded only "visited" would hand back that truncated `false` — and
 * `[a, chain]`, the same objects in the other order, would answer `true`. The
 * depth-keyed memo answers `true` either way, and still collapses the shapes
 * above, where every revisit happens at the same depth or shallower.
 */
const MAX_FILTER_DEPTH = 32

export function filterMentionsField(filter: unknown, field: string, depth = MAX_FILTER_DEPTH): boolean {
  return walkFilterForField(filter, field, depth, new WeakMap())
}

function walkFilterForField(
  filter: unknown,
  field: string,
  depth: number,
  seen: WeakMap<object, number>
): boolean {
  if (depth <= 0) {
    return false
  }

  if (typeof filter === 'object' && filter !== null) {
    // Trust a cached `false` only if that visit had at least this much budget.
    // A node explored with one level left would otherwise poison a later visit
    // that had thirty — see the worked example above.
    const exploredWith = seen.get(filter)
    if (exploredWith !== undefined && exploredWith >= depth) {
      return false
    }
    seen.set(filter, depth)
  }

  if (Array.isArray(filter)) {
    // A triple is an array too — `['id', '>', 100]` — and it is the only array
    // whose first element is a string, because every element of a filter array
    // is itself a triple or a group. So this branch fires only once we are
    // already inside a triple, and stopping here is deliberate: the remaining
    // two elements are the operator and the value, and matching a field name
    // against those would report `['severity', '=', 'id']` as a filter on `id`.
    if (typeof filter[0] === 'string') {
      return filter[0] === field
    }
    return filter.some(node => walkFilterForField(node, field, depth - 1, seen))
  }

  if (typeof filter === 'object' && filter !== null && 'conditions' in filter) {
    return walkFilterForField((filter as { conditions: unknown }).conditions, field, depth - 1, seen)
  }

  return false
}

/**
 * Reject the `restApi:v2` object dialect for the **native tail** walkers.
 *
 * Narrower than {@link assertArrayFilter} on purpose, because the mechanism is
 * different: `callTail` / `fetchTail` paginate through the separate `cursor`
 * parameter and forward `filter` verbatim, so nothing here needs to extend it.
 * What the portal accepts is therefore the only constraint, and it accepts more
 * than an array.
 *
 * Measured on an on-premise build (`SM_VERSION 26.700.0`), `main.eventlog.list`:
 *
 * | `filter` | portal |
 * | --- | --- |
 * | `[['auditTypeId', '=', 'USER_LOGIN']]` | accepted |
 * | `[{ logic: 'or', conditions: [...] }]` | accepted |
 * | `{ logic: 'or', conditions: [...] }` — bare group | **accepted** |
 * | `{ '>id': 1 }` — the v2 dialect | rejected, "Unknown filter condition" |
 *
 * On the same method and the same build, `select` turned out **not** to be
 * required: an empty body answered 200 with 44 items, with or without
 * `pagination`. #465 reported that shape answering HTTP 500 and asked for it to
 * be documented as a rule; it did not reproduce, so it is recorded here rather
 * than written into the docs as one. If it is ever seen again, this note is the
 * thing to correct.
 *
 * The grammar explains the split: `FilterStructure::fillStructure()` reads
 * `type` / `logic` / `conditions` / `negative` off a map and only falls through
 * to the positional `handleSimpleCondition()` — which dispatches on `count()`
 * and reads `[0]`, `[1]`, `[2]` — when none of them is present. So a group is a
 * shape the portal knows, and an operator-prefix map is not: there the operator
 * is a position, not a prefix on the field name as it was in v2.
 *
 * A bare group is thus left alone. Guarding it would reject what
 * {@link FilterV3.or} produces and what the portal answers to, which is a worse
 * outcome than the round trip this guard saves.
 *
 * @throws {SdkError} `JSSDK_ACTION_V3_TAIL_FILTER_INVALID`
 */
export function assertTailFilter(filter: unknown, action: string): void {
  if (filter === undefined || Array.isArray(filter) || isPortalFilterGroup(filter)) {
    return
  }

  // A code of its own rather than the list one: there `NOT_ARRAY` states the
  // condition exactly, here a non-array is valid and only the v2 dialect is
  // refused. Codes are documented as stable strings to match on, so one whose
  // name asserts something untrue of half its call sites is a cost paid by
  // whoever reads it and not by us.
  throw new SdkError({
    code: 'JSSDK_ACTION_V3_TAIL_FILTER_INVALID',
    description: `${action}: \`filter\` must be the restApi:v3 array form, e.g. [['id', '>', 100]] or FilterV3.build(...), or a logic group from FilterV3.or() / and() / not(). `
      + `The restApi:v2 object dialect ({ '>id': 100 }) is not accepted by the portal: a filter element carrying none of type/logic/conditions/negative is read positionally, so a map keyed by an operator prefix matches no condition it knows. `
      + `Rejected here rather than one round trip later, where the server reports it in wording that never mentions the dialect.`,
    status: 500
  })
}

/**
 * Thrown by {@link keysetPaginate} when the underlying v3 `call` reports a soft
 * error part-way through a walk. It carries both the raw `[key, Error]` entries
 * (so the eager `call*` helpers can fold them into a `Result` via `addError`)
 * and the flat messages (so the streaming `fetch*` helpers can rethrow as their
 * own action-specific `SdkError`).
 */
export class KeysetPaginationError extends Error {
  public readonly errors: Iterable<[string, Error]>
  public readonly messages: string[]

  constructor(errors: Iterable<[string, Error]>, messages: string[]) {
    super(messages.join('; '))
    this.name = 'KeysetPaginationError'
    this.errors = errors
    this.messages = messages
  }
}

/**
 * Per-helper plug-ins that adapt the shared keyset loop to either the emulated
 * `list` cursor (a `[field, '>', n]` filter) or the native `tail` cursor.
 */
export type KeysetPaginateStrategy = {
  /** REST API method name (e.g. `tasks.task.list`, `main.eventlog.tail`). */
  method: string
  /** Optional request id forwarded to `call`. */
  requestId?: string
  /** Key under `result` that holds the row array (e.g. `items`). */
  customKeyForResult: string | null
  /** Cursor value used for the very first page. */
  initialCursor: number | string
  /** Build the per-page request params for a given cursor value. */
  buildParams: (cursor: number | string) => TypeCallParams
  /**
   * Read the next cursor value from the last item of a full page. Return `null`
   * to stop pagination — used when the cursor field cannot be read from the
   * response (the loop logs {@link KeysetPaginateStrategy.noCursorWarning}).
   */
  readNextCursor: (lastItem: Record<string, any>, rowsRead: number) => number | string | null
  /** Check a page before exposing it to the consumer. */
  checkPage?: (rows: unknown[]) => void
  /** Logged at `warning` level when `readNextCursor` returns `null`. */
  noCursorWarning: string
  /** Label logged at `error` level when the underlying `call` fails. */
  errorLabel: string
  /**
   * Caller-facing name of the action, e.g. `callList.make` — the wording the
   * filter guards already use, so both errors from one action read alike.
   * Separate from {@link KeysetPaginateStrategy.errorLabel}, which is an
   * internal log label (`callFastListMethod`) and does not belong in a message
   * the caller reads.
   */
  actionLabel: string
  /**
   * What to check when the cursor stops advancing, in the vocabulary of *this*
   * action: the list walkers expose `idKey` / `cursorIdKey`, the tail walkers
   * expose `cursorField`. See `actions/_cursor-stalled.ts` for the two texts.
   */
  stalledCursorHint: string
  /**
   * Which way this walk paginates, so the loop can tell a cursor that advanced
   * from one that went backwards.
   *
   * The list walkers are always `ASC` — they append `[cursorIdKey, '>', cursor]`
   * — while the tail walkers take the caller's `order`. See
   * `actions/_cursor-progress.ts` for what the direction buys.
   */
  cursorDirection: CursorDirection
  /** Page ceiling; see `_walk-bounds.ts`. */
  maxPages?: number
  /** Cancellation; see `_walk-bounds.ts`. */
  signal?: AbortSignal
}

/**
 * Shared keyset-pagination driver for the v3 list/tail helpers
 * (`callList`/`fetchList` and `callTail`/`fetchTail`).
 *
 * It repeatedly calls `actions.v3.call`, yields each page, and advances the
 * cursor until the data runs out. End-of-data is detected by the size of the
 * page the **server actually returns**, not the requested `limit`: the loop
 * tracks the largest page seen so far (`maxPageSize`) and stops only when a page
 * is shorter than that (or empty). This matters because some v3 methods (e.g.
 * `tasks.task.list`) silently cap the page below the requested `limit`; keying
 * the stop on `limit` would end the walk right after the first capped page.
 *
 * On a soft error it throws {@link KeysetPaginationError}; the calling helper
 * decides whether to fold it into a `Result` (eager) or rethrow as an
 * `SdkError` (streaming).
 *
 * A cursor that does not carry the walk forward is a different case and throws
 * `SdkError` directly, past that fold — see the guards below for why.
 *
 * @throws {KeysetPaginationError} when the underlying `call` reports a soft error
 * @throws {SdkError} `JSSDK_ACTION_CURSOR_STALLED` when the cursor comes back
 *   equal to the one just sent
 * @throws {SdkError} `JSSDK_ACTION_CURSOR_WENT_BACKWARDS` when it moves against
 *   the walk's own direction
 * @throws {SdkError} `JSSDK_ACTION_MAX_PAGES_EXCEEDED` when the walk reaches its
 *   page ceiling, and `JSSDK_ACTION_ABORTED` when its `signal` fires
 */
export async function* keysetPaginate<T = unknown>(
  b24: TypeB24,
  logger: LoggerInterface,
  strategy: KeysetPaginateStrategy
): AsyncGenerator<T[]> {
  let cursor = strategy.initialCursor
  let maxPageSize = 0
  let rowsRead = 0
  let pages = 0
  const maxPages = resolveMaxPages(strategy.actionLabel, strategy.maxPages)

  while (true) {
    // Before the request, so an already-aborted signal costs no round trip.
    assertNotAborted(strategy.signal, strategy.actionLabel, strategy.method)

    const response: AjaxResult<T> = await b24.actions.v3.call.make<T>({
      method: strategy.method,
      params: strategy.buildParams(cursor),
      requestId: strategy.requestId
    })

    if (!response.isSuccess) {
      logger.error(strategy.errorLabel, {
        method: strategy.method,
        requestId: strategy.requestId,
        messages: response.getErrorMessages()
      }).catch(() => {})
      throw new KeysetPaginationError(response.errors, response.getErrorMessages())
    }

    const responseData = response.getData()
    if (!responseData) {
      break
    }

    const resultData: T[] = (responseData.result as any)[strategy.customKeyForResult as any] as T[]
    // Guard against a wrong `customKeyForResult` (key absent → undefined): treat
    // a missing/non-array bucket as "no data" instead of throwing on `.length`.
    if (!Array.isArray(resultData) || resultData.length === 0) {
      break
    }

    const pageSize = resultData.length
    const lastItem = resultData[pageSize - 1] as Record<string, any>
    strategy.checkPage?.(resultData)
    rowsRead += pageSize
    pages += 1
    yield resultData
    // Again after the page has been handed over. The gap between `yield` and
    // the top of the loop is not empty - the stall guard and the ceiling both
    // sit in it - so a consumer that aborts while holding a page would
    // otherwise be told the read is too large, or that the cursor stalled,
    // when what actually happened is that they cancelled. No request is saved
    // by this check; the correct diagnosis is.
    assertNotAborted(strategy.signal, strategy.actionLabel, strategy.method)

    maxPageSize = Math.max(maxPageSize, pageSize)
    // Read rather than acted on: the cursor is inspected first, and only then
    // does a short page end the walk. See the note below the cursor checks.
    const isShortPage = pageSize < maxPageSize

    const next = lastItem ? strategy.readNextCursor(lastItem, rowsRead) : null

    // `readNextCursor` is declared to return `number | string | null`, but the
    // tail walkers read the value straight off the response — `lastItem[
    // cursorField]`, typed `any` — so nothing narrows it at runtime. A
    // `cursorField` naming an object- or array-valued field (ordinary in a v3
    // response) then yields a **fresh reference on every page**, which the stall
    // check below cannot see: `===` between two distinct objects is never true,
    // so the walk this guard exists to stop would run forever anyway.
    //
    // A non-primitive is therefore treated as no cursor at all and takes the
    // same warning-and-stop path as an unreadable one — in both cases
    // `cursorField` does not name a scalar, which is exactly what the warning
    // already tells the caller. This subsumes the `null` / `undefined` check it
    // replaces; the list walkers hand back `null` for an unparsable id and keep
    // the behaviour they had.
    if (typeof next !== 'number' && typeof next !== 'string') {
      // Silent when the page is short: the walk is ending here anyway, and a
      // warning about an unreadable cursor on the page that proves end-of-data
      // would fire at the close of every successful walk whose last page is
      // shaped differently. Only a full page needs the cursor.
      if (!isShortPage) {
        logger.warning(strategy.noCursorWarning).catch(() => {})
      }
      break
    }

    // Both cursor checks run **before** the short-page stop, and that ordering is
    // the fix for #496 rather than an accident. A page shorter than the largest
    // seen used to end the walk as "end of data" whatever the cursor did — so a
    // stalled page that happened to be short returned a truncated, overlapping
    // result and reported success. The two cases are separable after all: the
    // page condition asks for rows strictly past the cursor, so a row at or
    // before it cannot be in an answer that honoured the condition, however
    // short the page. A short page whose cursor did not move is a server
    // ignoring the condition, not the data running out.
    //
    // `===` rather than `==`, so no genuinely different value is read as a stall
    // — `0 == ''` and `0 == false` are true, and stopping on one of those would
    // be stopping on a lie. The cost is one extra request when a server changes
    // only the type of an identical cursor (`100` → `'100'`): that reads as
    // movement, and the guard fires on the next page once the type settles.
    if (next === cursor) {
      throw cursorStalledError(strategy.actionLabel, strategy.stalledCursorHint)
    }

    // …and a cursor that moved, but the wrong way. A server alternating between
    // two pages never repeats the immediately preceding value, so the check
    // above never fires and the walk runs for ever (#495). Every cycle steps
    // backwards somewhere, and this is that step — for the price of a comparison
    // rather than the set of every cursor seen that deferred the issue.
    if (!cursorProgressed(next, cursor, strategy.cursorDirection)) {
      throw cursorWentBackwardsError(strategy.actionLabel, strategy.stalledCursorHint)
    }

    // End of data, now that the cursor has been vouched for.
    if (isShortPage) {
      break
    }

    // Last, so every cheaper stop wins: a stalled cursor is still reported
    // as a stall - the more specific diagnosis - instead of surfacing as "too
    // many pages" 10 000 requests later.
    //
    // A walk that ends exactly on its ceiling finishes only when its final page
    // is *short*: that is what proves end-of-data. When the row count is an
    // exact multiple of the page size the last page is full, nothing has proved
    // the data ended, and the ceiling fires - so `maxPages: 10` over exactly 500
    // rows at 50 a page reports the ceiling. It cannot be otherwise without
    // spending a request the caller's ceiling did not allow. The eager walkers
    // hand back every row they read, so nothing is lost to it.
    if (pages >= maxPages) {
      throw maxPagesExceededError(strategy.actionLabel, strategy.method, maxPages)
    }

    cursor = next
  }
}
