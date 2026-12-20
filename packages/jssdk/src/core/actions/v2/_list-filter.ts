import type { TypeFilterV2 } from '../../../types/http'

/** Both v2 walkers update their own cursor in place. Never mutate the caller's filter. */
export function createListFilter(filter: TypeFilterV2 | undefined, key: string): TypeFilterV2 {
  const value = filter?.[key]
  // Compare the initial cursor to subsequent numeric page ids on the same scale.
  const cursor = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
  return {
    ...filter,
    [key]: typeof cursor === 'number' && Number.isSafeInteger(cursor) && cursor > 0 ? cursor : 0
  }
}
