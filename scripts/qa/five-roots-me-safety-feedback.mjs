import assert from 'node:assert/strict';

export const feedbackMethod = 'testPrivateFeedbackOwnerFollowUpAndPeerIsolationWithMailDisabled';
export const feedbackPhases = ['empty', 'draft-cancelled', 'created', 'creator-reloaded',
  'comment-sent', 'peer-denied', 'owner-read-comment', 'complete'];

export function verifyFeedbackSnapshot(phase, snapshot, owner, expected) {
  const index = feedbackPhases.indexOf(phase);
  assert(index >= 0);
  const created = index >= feedbackPhases.indexOf('created');
  const commented = index >= feedbackPhases.indexOf('comment-sent');
  const { posts, comments, votes } = snapshot;
  assert.equal(posts.length, created ? 1 : 0);
  assert.equal(votes.length, 0, 'Private requests must not create votes.');
  assert.equal(comments.length, commented ? 1 : 0);
  if (!created) return;
  const post = posts[0];
  assert.equal(post.userId, owner.id);
  assert.equal(post.audience, 'SUPPORT_ONLY');
  assert.equal(post.topic, 'IDEA');
  assert.equal(post.title, expected.feedbackTitle);
  assert.equal(post.message, expected.feedbackMessage);
  assert.equal(post.emailSentAt, null);
  assert.equal(post.emailProviderId, null);
  if (commented) {
    const comment = comments[0];
    assert.equal(comment.feedbackId, post.id);
    assert.equal(comment.userId, owner.id);
    assert.equal(comment.body, expected.commentBody);
    assert.equal(comment.isOfficial, false);
  }
}

// The observer is a passive reader. Even with the exact ID, the other
// fixture account must get the same response as for a missing request.
export async function verifyPrivateInbox({ board, account, owner, snapshot, get }) {
  const post = snapshot.posts[0];
  const own = account.id === owner.id;
  assert.equal(board.viewer.isAdmin, false);
  assert.equal(board.posts.length, post && own ? 1 : 0);
  if (!post) return;
  const path = '/api/v1/feedback/' + post.id;
  if (!own) {
    assert.equal(await get(path, account, 404), undefined);
    return;
  }
  const { post: detail } = await get(path, account, 200);
  for (const item of [board.posts[0], detail]) {
    assert.equal(item.id, post.id);
    assert.equal(item.topic, 'idea');
    assert.equal(item.title, post.title);
    assert.equal(item.message, post.message);
    assert.equal(item.author.id, owner.id);
    assert.equal(item.author.username, owner.identifier);
    assert.equal(item.up, 0);
    assert.equal(item.down, 0);
    assert.equal(item.score, 0);
    assert.equal(item.myVote, null);
    assert.equal(item.commentCount, snapshot.comments.length);
  }
  assert.equal(detail.comments.length, snapshot.comments.length);
  if (snapshot.comments.length) {
    const comment = detail.comments[0];
    assert.equal(comment.id, snapshot.comments[0].id);
    assert.equal(comment.body, snapshot.comments[0].body);
    assert.equal(comment.isOfficial, false);
    assert.equal(comment.author.id, owner.id);
    assert.equal(comment.author.username, owner.identifier);
  }
}
