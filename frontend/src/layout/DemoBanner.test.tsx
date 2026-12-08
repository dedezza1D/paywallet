import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { DemoBanner } from './AppLayout'

const { credentials } = vi.hoisted(() => ({ credentials: vi.fn() }))

vi.mock('../api/session', () => ({ demoCredentials: credentials }))

it('shows the PIN of a demo account and its sign-in details on request', async () => {
  credentials.mockReturnValue({ email: 'visitor-0a1b2c3d@demo.invalid', password: 'generated-password', pin: '482915' })
  render(<DemoBanner />)

  expect(screen.getByText('482915')).toBeInTheDocument()
  expect(screen.queryByText(/visitor-0a1b2c3d/)).not.toBeInTheDocument()
  await userEvent.setup().click(screen.getByRole('button', { name: 'Show sign-in details' }))
  expect(screen.getByText(/visitor-0a1b2c3d@demo\.invalid/)).toHaveTextContent('generated-password')
})

it('shows nothing for a regular account', () => {
  credentials.mockReturnValue(null)
  const { container } = render(<DemoBanner />)

  expect(container).toBeEmptyDOMElement()
})
