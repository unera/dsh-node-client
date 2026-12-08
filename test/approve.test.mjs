/**
 * A question to the human as an internal command: `#INTERNAL.APPROVE` and cancellation by number.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { abortAllApprovals, activeApprovals, handleApproveCommand } from '../lib/approve-command.mjs'
import { cancelRunning } from '../lib/running.mjs'

const ctx = (behaviour) => ({ approver: { command: 'askpass', run: (options) => behaviour(options) } })
const payload = (outcome) => JSON.parse(outcome.results[0].text)

test('human consent is approved', async () => {
  const out = await handleApproveCommand({ seq: 1, args: { id: 'a', text: 'можно?' }, timeout: 60 },
    ctx(async ({ signal }) => {
      assert.equal(signal.aborted, false, 'диалог получает живой сигнал')
      return true
    }))
  assert.equal(out.code, 'approved')
  assert.equal(payload(out).approved, true)
  assert.equal(payload(out).outcome, 'allow', 'исход называется так, как его ждёт сервер')
  assert.equal(activeApprovals(), 0, 'после ответа диалог снят с учёта')
})

test('human refusal is deny, and the answer is not a failed command', async () => {
  const out = await handleApproveCommand({ seq: 2, args: { id: 'b', text: 'нет?' }, timeout: 60 }, ctx(async () => false))
  // `ok: true` matters: the queue drops `results` of a failed command, and "the person said
  // no" is the answer we were asked for, not a failure of the command
  assert.equal(out.ok, true)
  assert.equal(payload(out).approved, false)
  assert.equal(payload(out).outcome, 'deny')
})

test('#INTERNAL.CANCEL by number closes a hanging question', async () => {
  const pending = handleApproveCommand({ seq: 3, args: { id: 'c', text: '?' }, timeout: 600 },
    ctx(({ signal }) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(Object.assign(new Error('отменён'), { code: 'cancelled' })))
      void resolve
    })))
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(activeApprovals(), 1, 'вопрос висит и ждёт человека')

  // this is exactly how the cancellation arrives: as a command by number
  const cancelled = cancelRunning(3)
  assert.equal(payload(cancelled).cancelled, true, 'CANCEL обязан найти диалог, а не пустоту')

  const out = await pending
  // the server took the question back: the answer says so, and it is still a command that ran
  assert.equal(out.ok, true)
  assert.equal(payload(out).outcome, 'cancelled')
  assert.equal(activeApprovals(), 0)
})

test('a change of the server generation closes open questions', async () => {
  let aborted = 0
  const dialogs = [4, 5].map((seq) => handleApproveCommand({ seq, args: { id: String(seq), text: '?' }, timeout: 600 },
    ctx(({ signal }) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => {
        aborted += 1
        reject(Object.assign(new Error('aborted'), { code: 'cancelled' }))
      })
    }))))
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(activeApprovals(), 2)
  abortAllApprovals()
  await Promise.all(dialogs)
  assert.equal(aborted, 2, 'вопросы, на которые уже некому ответить, закрываются')
  assert.equal(activeApprovals(), 0)
})

test('no approval tool means an honest error, not silence', async () => {
  const out = await handleApproveCommand({ seq: 6, args: { id: 'x', text: '?' } }, { approver: { command: null } })
  assert.equal(out.ok, false)
  assert.equal(out.code, 'no_local_approver')
})
