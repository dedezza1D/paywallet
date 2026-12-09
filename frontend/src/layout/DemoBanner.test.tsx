import { session } from '@paywallet/core'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it } from 'vitest'
import { testTokens } from '../test/session'
import { DemoBanner } from './AppLayout'

it('shows the PIN of a demo account and its sign-in details on request', async () => {
  session.startDemo({
    tokens: testTokens(),
    credentials: { email: 'visitor-0a1b2c3d@demo.invalid', password: 'generated-password', pin: '482915' },
  })
  render(<DemoBanner />)

  expect(screen.getByText('482915')).toBeInTheDocument()
  expect(screen.queryByText(/visitor-0a1b2c3d/)).not.toBeInTheDocument()
  await userEvent.setup().click(screen.getByRole('button', { name: 'Show sign-in details' }))
  expect(screen.getByText(/visitor-0a1b2c3d@demo\.invalid/)).toHaveTextContent('generated-password')
})

it('shows nothing for a regular account', () => {
  session.start(testTokens())
  const { container } = render(<DemoBanner />)

  expect(container).toBeEmptyDOMElement()
})
