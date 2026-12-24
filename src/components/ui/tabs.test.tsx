// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, it } from 'vitest';

import { Tabs, TabsContent, TabsList, TabsTrigger } from './tabs';

afterEach(cleanup);

function Example() {
  const [value, setValue] = useState('week');
  return (
    <Tabs value={value} onValueChange={setValue}>
      <TabsList aria-label="Period">
        <TabsTrigger value="week">Week</TabsTrigger>
        <TabsTrigger value="month">Month</TabsTrigger>
      </TabsList>
      <TabsContent value="week">This week</TabsContent>
      <TabsContent value="month">This month</TabsContent>
    </Tabs>
  );
}

it('is a tab list whose panel is named by its tab', () => {
  render(<Example />);
  expect(screen.getByRole('tablist', { name: 'Period' })).toBeTruthy();
  expect(screen.getByRole('tabpanel', { name: 'Week' }).textContent).toBe('This week');
});

it('moves between tabs with the arrow keys, with one stop for Tab', () => {
  render(<Example />);
  const week = screen.getByRole('tab', { name: 'Week' });
  const month = screen.getByRole('tab', { name: 'Month' });
  week.focus();
  fireEvent.keyDown(week, { key: 'ArrowRight' });
  expect(document.activeElement).toBe(month);
  expect(month.getAttribute('aria-selected')).toBe('true');
  expect([week.tabIndex, month.tabIndex]).toEqual([-1, 0]);
  fireEvent.keyDown(month, { key: 'ArrowRight' });
  expect(week.getAttribute('aria-selected')).toBe('true');
});
