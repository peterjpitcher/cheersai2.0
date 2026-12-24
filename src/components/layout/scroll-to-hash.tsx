'use client';

import { useEffect } from 'react';

/**
 * Goes to the section named in the address once the page's sections exist. The browser and the
 * router look for it while the loading placeholder is still showing, so render this beside them.
 */
export function ScrollToHash() {
  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (id) document.getElementById(id)?.scrollIntoView();
  }, []);
  return null;
}
