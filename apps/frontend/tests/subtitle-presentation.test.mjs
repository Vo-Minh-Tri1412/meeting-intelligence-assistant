import test from 'node:test';
import assert from 'node:assert/strict';
import {splitText} from '../src/components/meeting/splitSubtitleText.mjs';

const rejoin = lines => lines.map(line=>line.text).join('');
const raw = '  Một hai ba bốn năm sáu bảy tám chín mười.\nMột một hai ba bốn năm sáu bảy tám chín!  ';

test('long rows prefer punctuation and preserve exact raw text and repeated words',()=>{
  const lines=splitText(raw);
  assert.deepEqual(lines.map(l=>l.endWord),[10,20]);
  assert.equal(rejoin(lines),raw);
  assert.equal(rejoin(splitText(' \t\n ')),' \t\n ');
});

test('offset proposals only cut the original text at token boundaries',()=>{
  const lines=splitText(raw,[10,12]);
  assert.deepEqual(lines.map(l=>l.endWord),[10,12,20]);
  assert.equal(lines[1].text,'Một một ');
  assert.equal(rejoin(lines),raw);
  for(const proposal of [[12,10],[10,10],[0],[20],[2.5],['rewrite'],{offsets:[10],text:'rewrite'}]){
    assert.deepEqual(splitText(raw,proposal),splitText(raw));
  }
});
