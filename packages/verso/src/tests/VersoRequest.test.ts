import { describe, expect } from 'vitest';
import { VersoRequest } from '../core/common/VersoRequest';
import { initAbort } from '../core/common/abort';
import { getServerStash } from '../core/server/stash';
import { testWithRLS } from '../userland/testing/rls';
import { serverSide, clientSide } from '../userland/testing/isomorphic';

const URL = 'https://app.example.com/search?q=shoes&page=2';

function postRequest(body = 'a=1'): Request {
  return new Request(URL, {
    method: 'POST',
    body,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Test': 'yes' },
  });
}

describe('VersoRequest', () => {
  testWithRLS('url and method come from the request', () => {
    const vr = new VersoRequest(postRequest());
    expect(vr.url).toBe(URL);
    expect(vr.method).toBe('POST');
  });

  testWithRLS('getQuery returns the url query params', () => {
    const query = new VersoRequest(postRequest()).getQuery();
    expect(query.get('q')).toBe('shoes');
    expect(query.get('page')).toBe('2');
  });

  testWithRLS('the body methods do not use up the body', async () => {
    const vr = new VersoRequest(postRequest('{"a":1}'));
    expect(await vr.text()).toBe('{"a":1}');
    expect(await vr.json()).toEqual({ a: 1 });
    expect(new TextDecoder().decode(await vr.bytes())).toBe('{"a":1}');
    expect(await new Response(vr.body).text()).toBe('{"a":1}');
    expect(await vr.text()).toBe('{"a":1}');
    expect(vr.bodyUsed).toBe(false);
  });

  testWithRLS('signal is the verso abort signal', () => {
    const { signal } = new AbortController();
    initAbort(signal);
    expect(new VersoRequest(postRequest()).signal).toBe(signal);
  });

  serverSide(() => {
    testWithRLS('getServerRequest returns a clone of the server request', async () => {
      const serverRequest = postRequest();
      getServerStash().request = serverRequest;
      const clone = new VersoRequest(serverRequest).getServerRequest()!;
      expect(clone).not.toBe(serverRequest);
      expect(clone.url).toBe(URL);
      expect(clone.headers.get('X-Test')).toBe('yes');
      expect(await clone.text()).toBe('a=1');
      // reading the clone does not use up the server request
      expect(serverRequest.bodyUsed).toBe(false);
    });
  });

  clientSide(() => {
    testWithRLS('getServerRequest returns null', () => {
      expect(new VersoRequest(postRequest()).getServerRequest()).toBeNull();
    });
  });
});
