import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { feedbackMethod, feedbackPhases, verifyFeedbackSnapshot, verifyPrivateInbox } from './five-roots-me-safety-feedback.mjs';

const owner = { id: 'author-id', identifier: 'author' };
const peer = { id: 'peer-id', identifier: 'peer' };
const expected = { feedbackTitle: 'Synthetic title', feedbackMessage: 'Synthetic request', commentBody: 'Synthetic follow-up' };
function fixture() {
  const author = { id: owner.id, username: owner.identifier };
  const post = { id: 'request-id', userId: owner.id, topic: 'IDEA', audience: 'SUPPORT_ONLY',
    title: expected.feedbackTitle, message: expected.feedbackMessage, emailSentAt: null, emailProviderId: null };
  const comment = { id: 'comment-id', feedbackId: post.id, userId: owner.id, body: expected.commentBody, isOfficial: false };
  const snapshot = { posts: [post], comments: [comment], votes: [] };
  const summary = { id: post.id, topic: 'idea', title: post.title, message: post.message,
    author, score: 0, up: 0, down: 0, myVote: null, commentCount: 1 };
  const detail = { ...summary, comments: [{ id: comment.id, body: comment.body, isOfficial: false, author }] };
  return { snapshot, detail, board: { viewer: { isAdmin: false }, posts: [summary] } };
}

test('The observer accepts exactly the private follow-up phases emitted by the selected native UI case', async () => {
  const source = await readFile(new URL('../../ios-native/SideSeatUITests/FiveRootMeSafetyUITests.swift', import.meta.url), 'utf8');
  const start = source.indexOf('func ' + feedbackMethod + '()');
  assert(start >= 0);
  const body = source.slice(start, source.indexOf('private var feedbackRows', start));
  assert.deepEqual([...body.matchAll(/try phase\("([a-z-]+)"\)/g)].map(match => match[1]), feedbackPhases);
  assert.match(body, /login\("peer"\); try openFeedback\(\)\s+try requireEmptyFeedback\(\)/);
  assert.doesNotMatch(body, /tap\(app\.buttons\["feedback-(up|down)vote"/);
});

test('The private request, follow-up, and both author and peer reads are checked at each barrier', async () => {
  for (const phase of feedbackPhases) {
    const { snapshot, board, detail } = fixture();
    const before = ['empty', 'draft-cancelled'].includes(phase);
    if (before) { snapshot.posts = []; board.posts = []; }
    if (before || ['created', 'creator-reloaded'].includes(phase)) {
      snapshot.comments = [];
      detail.comments = [];
      detail.commentCount = 0;
      if (!before) board.posts[0].commentCount = 0;
    }
    verifyFeedbackSnapshot(phase, snapshot, owner, expected);
    const calls = [];
    async function get(path, account, status) {
      assert.equal(path, '/api/v1/feedback/request-id');
      calls.push([account.id, status]);
      return account === owner ? { post: detail } : undefined;
    }
    await verifyPrivateInbox({ board, account: owner, owner, snapshot, get });
    await verifyPrivateInbox({ board: { ...board, posts: [] }, account: peer, owner, snapshot, get });
    assert.deepEqual(calls, before ? [] : [[owner.id, 200], [peer.id, 404]]);
  }
});

test('Votes, public requests, peer-authored follow-ups and leaks in a denied response fail the observer', async () => {
  for (const mutate of [
    snapshot => { snapshot.votes.push({ userId: peer.id }); },
    snapshot => { snapshot.posts[0].audience = 'PUBLIC'; },
    snapshot => { snapshot.comments[0].userId = peer.id; },
    snapshot => { snapshot.comments[0].isOfficial = true; },
    snapshot => { snapshot.posts[0].emailProviderId = 'unexpected'; },
  ]) {
    const { snapshot } = fixture();
    mutate(snapshot);
    assert.throws(() => verifyFeedbackSnapshot('complete', snapshot, owner, expected));
  }
  const { snapshot, board, detail } = fixture();
  const options = { owner, account: peer, board, snapshot, get: async () => ({ post: detail }) };
  await assert.rejects(verifyPrivateInbox(options));
  await assert.rejects(verifyPrivateInbox({ ...options, board: { ...board, posts: [] } }));
  detail.comments[0].author = { id: peer.id, username: peer.identifier };
  await assert.rejects(verifyPrivateInbox({ ...options, account: owner }));
});
