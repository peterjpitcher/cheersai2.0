// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ScrollToHash } from './scroll-to-hash';

afterEach(() => {
  cleanup();
  window.location.hash = '';
});

describe('a link to one section of a page that loads after its placeholder', () => {
  it.each(['billing', 'management-app-connection'])('scrolls to #%s once the sections are there', (id) => {
    const scrolled = vi.fn();
    window.location.hash = `#${id}`;
    render(
      <>
        <section id={id} ref={(node) => { if (node) node.scrollIntoView = scrolled; }} />
        <ScrollToHash />
      </>,
    );
    expect(scrolled).toHaveBeenCalledTimes(1);
  });

  it('does nothing without a section in the address', () => {
    const scrolled = vi.fn();
    render(
      <>
        <section id="billing" ref={(node) => { if (node) node.scrollIntoView = scrolled; }} />
        <ScrollToHash />
      </>,
    );
    expect(scrolled).not.toHaveBeenCalled();
  });
});
