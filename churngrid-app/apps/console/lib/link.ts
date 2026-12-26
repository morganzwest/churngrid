'use client';
import { useEffect, useState } from 'react';

/** The secret at the end of an emailed link. It is taken out of the address at once, so that it is in no history. */
export function useLink(): string | undefined {
  const [link, setLink] = useState<string>();
  useEffect(() => {
    // In development React runs this twice, and the second time the address is already clean
    const secret = location.hash.slice(1);
    if (secret) history.replaceState(null, '', location.pathname);
    setLink((before) => secret || before || '');
  }, []);
  return link;
}
