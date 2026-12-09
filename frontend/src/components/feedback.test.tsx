import { ApiError } from '@paywallet/core'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { MemoryRouter } from 'react-router'
import { beforeAll, expect, it, vi } from 'vitest'
import { actionError, FeedbackProvider, usePin } from './feedback'

beforeAll(() => {
  // jsdom does not open <dialog> elements on its own.
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }
})

function Pay({ run }: { run: (pin: string) => Promise<string> }) {
  const withPin = usePin()
  const [outcome, setOutcome] = useState('')
  return (
    <>
      <button onClick={() => withPin({ title: 'Confirm', run }).then(setOutcome, (e) => setOutcome(actionError(e) ?? 'cancelled'))}>
        Pay
      </button>
      <p data-testid="outcome">{outcome}</p>
    </>
  )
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

it('keeps the dialog open after a wrong PIN and completes with the right one', async () => {
  const run = vi.fn(async (pin: string) => {
    if (pin !== '482915') throw new ApiError(403, 'Invalid transaction PIN')
    return 'paid'
  })
  const user = renderWith(run)

  await user.click(screen.getByRole('button', { name: 'Pay' }))
  await user.type(screen.getByLabelText(/transaction pin/i), '111111')
  await user.click(screen.getByText('Confirm', { selector: 'button' }))
  expect(await screen.findByText(/wrong pin/i)).toBeInTheDocument()

  await user.type(screen.getByLabelText(/transaction pin/i), '482915')
  await user.click(screen.getByText('Confirm', { selector: 'button' }))

  expect(await screen.findByText('paid')).toBeInTheDocument()
  expect(run).toHaveBeenCalledTimes(2)
})

it('passes other errors to the caller and treats closing as a cancellation', async () => {
  const user = renderWith(async () => {
    throw new ApiError(422, 'Insufficient balance')
  })

  await user.click(screen.getByRole('button', { name: 'Pay' }))
  await user.type(screen.getByLabelText(/transaction pin/i), '482915')
  await user.click(screen.getByText('Confirm', { selector: 'button' }))
  expect(await screen.findByText('Insufficient balance')).toBeInTheDocument()

  await user.click(screen.getByRole('button', { name: 'Pay' }))
  await user.click(screen.getByRole('button', { name: 'Close' }))
  expect(await screen.findByText('cancelled')).toBeInTheDocument()
})
