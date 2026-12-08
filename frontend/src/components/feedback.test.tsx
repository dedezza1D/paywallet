import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { beforeAll, expect, it, vi } from 'vitest'
import { FeedbackProvider, usePin } from './feedback'

beforeAll(() => {
  // jsdom does not open <dialog> elements on its own.
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }
})

function Pay({ run }: { run: (pin: string) => Promise<string> }) {
  const withPin = usePin()
  return <button onClick={() => void withPin({ title: 'Confirm', run }).catch(() => undefined)}>Pay</button>
}

function renderWith(run: (pin: string) => Promise<string>) {
  render(
    <MemoryRouter>
      <FeedbackProvider>
        <Pay run={run} />
      </FeedbackProvider>
    </MemoryRouter>,
  )
  return userEvent.setup()
}

it('keeps the dialog open while the payment is in flight', async () => {
  let finish: (value: string) => void = () => {}
  const run = vi.fn(() => new Promise<string>((resolve) => { finish = resolve }))
  const user = renderWith(run)
  await user.click(screen.getByRole('button', { name: 'Pay' }))
  await user.type(await screen.findByLabelText(/Transaction PIN/), '482915')
  await user.keyboard('{Enter}')

  await user.click(screen.getByRole('button', { name: 'Close' }))

  expect(screen.getByLabelText(/Transaction PIN/)).toBeInTheDocument()
  finish('done')
})
