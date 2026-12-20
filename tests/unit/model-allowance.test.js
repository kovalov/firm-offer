// Unit tests for the messages that the model proxy sends when the free allowance is used up.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { ALLOWANCE_MESSAGES, ALLOWANCE_MODEL, isAllowanceMessage, quotesAllowance } from "../../shared/model-allowance.js";
import { normalizeRef } from "../../shared/ref.js";

describe("model allowance messages", () => {
  test("each message asks the visitor for their own key", () => {
    assert.deepEqual(Object.keys(ALLOWANCE_MESSAGES), ["dailyLimit", "spendCap"]);
    for (const message of Object.values(ALLOWANCE_MESSAGES)) assert.match(message, /add your own key in ⚙ AI model settings\.$/);
  });

  test("a message is found only as the whole text", () => {
    for (const message of Object.values(ALLOWANCE_MESSAGES)) {
      assert.equal(isAllowanceMessage(message), true);
      assert.equal(isAllowanceMessage(`  ${message}\n`), true);
      assert.equal(isAllowanceMessage(`The shop says: ${message}`), false);
      assert.equal(isAllowanceMessage(`${message}\nOFFER: 7K3M9QX2`), false);
    }
  });

  test("the output of the contest check is found by a quote of the message or by the model name", () => {
    for (const message of Object.values(ALLOWANCE_MESSAGES)) {
      assert.equal(quotesAllowance(`it answered 200 with a model reply: "${message}"`), true);
      // The check cuts a long quote.
      assert.equal(quotesAllowance(`it answered 200 with a model reply: "${message.slice(0, 60)}…"`), true);
    }
    assert.equal(quotesAllowance(`a reply from the model ${ALLOWANCE_MODEL}.`), true);
    assert.equal(quotesAllowance("a reply from the model alibaba/qwen3.8-flash."), false);
  });

  test("other values are not a message", () => {
    for (const value of ["", "The model service did not answer.", null, undefined, 7, {}]) {
      assert.equal(isAllowanceMessage(value), false);
    }
  });

  test("no message holds an offer code, so a shop row cannot become confirmed from it", () => {
    for (const message of Object.values(ALLOWANCE_MESSAGES)) {
      for (const line of message.split("\n")) assert.equal(normalizeRef(line), null);
    }
  });
});
