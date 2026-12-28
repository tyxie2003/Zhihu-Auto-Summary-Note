/* Run: node --test tests/test_capture_scope.cjs
 * Scope regressions use synthetic elements, never a user's saved Zhihu page.
 */
const {test} = require('node:test');
const assert = require('node:assert/strict');
const core = require('../browser/zhihu-notes.user.js');

function scopeFixture({insideBroadComment = false, nestedSemanticAnswer = false, trueComment = false, otherAnswer = false} = {}) {
  const broad = {type: 'non-comment layout'}, comment = {type: 'actual comment'};
  const card = {
    matches: () => true,
    contains: element => element === broad || element === comment,
    querySelectorAll: () => [body]
  };
  const unrelatedAnswer = {type: 'nested .AnswerItem'};
  const body = {
    closest(selector) {
      if (selector === '.AnswerItem') return otherAnswer ? unrelatedAnswer : card;
      if (selector.includes('.Comments-container')) return trueComment ? comment : null;
      if (selector.includes('[class*="Comment"]')) return insideBroadComment ? broad : null;
      if (selector.includes('[itemtype="http://schema.org/Answer"]')) return nestedSemanticAnswer ? {type:'nested semantic wrapper'} : card;
      return null;
    }
  };
  return {card, body};
}

test('body remains owned under a non-comment layout that contains the word Comment', () => {
  const {card, body} = scopeFixture({insideBroadComment: true});
  assert.deepEqual(core.ownNodes(card, '.RichContent-inner .RichText'), [body]);
});

test('nested schema.org/Answer markup does not steal an AnswerItem’s real body', () => {
  const {card, body} = scopeFixture({nestedSemanticAnswer: true});
  assert.deepEqual(core.ownNodes(card, '.RichContent-inner .RichText'), [body]);
});

test('real comment containers and a nested different AnswerItem remain excluded', () => {
  for (const params of [{trueComment: true}, {otherAnswer: true}]) {
    const {card} = scopeFixture(params);
    assert.equal(core.ownNodes(card, '.RichContent-inner .RichText').length, 0);
  }
});

test('text in an ordinary layout with a Comment-like class is not discarded', () => {
  const doc = {defaultView: {getComputedStyle: () => ({display:'block', visibility:'visible'})}};
  const text = {nodeType:3, nodeValue:'这才是正文'};
  const wrapper = {
    nodeType:1, tagName:'SPAN', ownerDocument:doc, hidden:false,
    getAttribute: () => null, childNodes:[text],
    matches(selector) { return selector.includes('[class*="Comment"]') && !selector.includes('.Comments-container'); }
  };
  assert.equal(core.plainText(wrapper).text, '这才是正文');
});
