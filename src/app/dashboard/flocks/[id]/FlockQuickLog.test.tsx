import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock('@/lib/actions/dashboard-actions', () => ({ logWeight: vi.fn() }))
vi.mock('@/lib/actions/feed-actions', () => ({ createFeedingLog: vi.fn() }))
vi.mock('@/lib/actions/egg-actions', () => ({ createEggProduction: vi.fn() }))
vi.mock('@/lib/actions/batch-actions', () => ({ logHealthEvent: vi.fn(), logMortalityInIsolation: vi.fn() }))
vi.mock('@/lib/actions/order-actions', () => ({ createOrder: vi.fn() }))
vi.mock('@/lib/actions/expense-actions', () => ({ createExpense: vi.fn() }))

import { FlockQuickLog } from './FlockQuickLog'

const buttons = (canLogFeed: boolean, canLogWeight: boolean) => {
  const page = document.createElement('div')
  page.innerHTML = renderToStaticMarkup(
    <FlockQuickLog
      batchId="b1" batchName="Layers" currentCount={50} isLayer feedInventory={[]} allocationBatches={[]}
      canEditFinance={false} canLogFeed={canLogFeed} canLogWeight={canLogWeight}
    />,
  )
  return Array.from(page.querySelectorAll('button')).map((button) => button.textContent)
}

describe('flock quick log', () => {
  it('shows Feed and Weight to people who may log them', () => {
    expect(buttons(true, true)).toEqual(['Weight', 'Feed', 'Eggs', 'Deaths / sick', 'Sale'])
  })

  it('hides each on its own', () => {
    expect(buttons(false, true)).toEqual(['Weight', 'Eggs', 'Deaths / sick', 'Sale'])
    expect(buttons(true, false)).toEqual(['Feed', 'Eggs', 'Deaths / sick', 'Sale'])
  })
})
