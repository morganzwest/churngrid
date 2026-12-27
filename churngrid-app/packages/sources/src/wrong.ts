import { Fault } from '@churngrid/contract';

export const gone = () => new Fault('not-found', 'There is nothing at this address.');
export const wrong = (field: string, message: string) =>
  new Fault('the-form-has-problems', 'Some of this needs changing.', { errors: [{ field, message }] });
