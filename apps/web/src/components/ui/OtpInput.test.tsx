import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { OtpInput } from './OtpInput';

function Harness({
  onComplete,
  invalid = false,
}: {
  onComplete?: (c: string) => void;
  invalid?: boolean;
}) {
  const [value, setValue] = useState('');
  return (
    <>
      <OtpInput
        length={6}
        value={value}
        onChange={setValue}
        label="Код"
        invalid={invalid}
        autoFocus
        {...(onComplete ? { onComplete } : {})}
      />
      <output data-testid="value">{value}</output>
    </>
  );
}

const cells = () =>
  within(screen.getByRole('group', { name: 'Код' })).getAllByRole<HTMLInputElement>('textbox');
const cell = (i: number): HTMLInputElement => {
  const el = cells()[i];
  if (!el) throw new Error(`no cell ${String(i)}`);
  return el;
};
const shown = () =>
  cells()
    .map((c) => c.value || '_')
    .join('');

describe('OtpInput', () => {
  it('група з підписом, клітинки за довжиною коду, numeric і one-time-code', () => {
    render(<Harness />);
    expect(cells()).toHaveLength(6);
    expect(cells()[0]?.getAttribute('autocomplete')).toBe('one-time-code');
    expect(cells().every((c) => c.getAttribute('inputmode') === 'numeric')).toBe(true);
    expect(cells()[2]?.getAttribute('aria-label')).toBe('Код: 3 / 6');
    expect(document.activeElement).toBe(cells()[0]);
  });

  it('автоперехід, фільтр нецифр і автосабміт рівно один раз', async () => {
    const user = userEvent.setup();
    const done = vi.fn();
    render(<Harness onComplete={done} />);
    await user.keyboard('12a34');
    expect(shown()).toBe('1234__');
    expect(document.activeElement).toBe(cells()[4]);
    expect(done).not.toHaveBeenCalled();
    await user.keyboard('56');
    expect(done).toHaveBeenCalledTimes(1);
    expect(done).toHaveBeenCalledWith('123456');
  });

  it('Backspace повертає назад, стрілки рухають фокус', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.keyboard('123');
    expect(document.activeElement).toBe(cells()[3]);
    await user.keyboard('{Backspace}');
    expect(shown()).toBe('12____');
    expect(document.activeElement).toBe(cells()[2]);
    await user.keyboard('{ArrowLeft}{ArrowLeft}');
    expect(document.activeElement).toBe(cells()[0]);
    await user.keyboard('9');
    expect(shown()).toBe('92____');
    await user.keyboard('{End}');
    expect(document.activeElement).toBe(cells()[5]);
  });

  it('вставка розкладає код по клітинках', async () => {
    const user = userEvent.setup();
    const done = vi.fn();
    render(<Harness onComplete={done} />);
    await user.click(cell(2));
    await user.paste('12 34-56');
    expect(shown()).toBe('123456');
    expect(done).toHaveBeenCalledWith('123456');
  });

  it('часткова вставка — з поточної клітинки', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(cell(1));
    await user.paste('78');
    expect(shown()).toBe('_78___');
    expect(document.activeElement).toBe(cells()[3]);
  });

  it('SMS/менеджер паролів заповнює першу клітинку цілим кодом', () => {
    const done = vi.fn();
    render(<Harness onComplete={done} />);
    fireEvent.change(cell(0), { target: { value: '654321' } });
    expect(shown()).toBe('654321');
    expect(done).toHaveBeenCalledWith('654321');
  });

  it('стан помилки — aria-invalid на клітинках', () => {
    render(<Harness invalid />);
    expect(cells().every((c) => c.getAttribute('aria-invalid') === 'true')).toBe(true);
    expect(screen.getByRole('group', { name: 'Код' }).className).toContain('invalid');
  });
});
