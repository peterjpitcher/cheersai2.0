/** Thrown when a token cannot be had until a person connects the account again. */
export class ReconnectNeededError extends Error {
  constructor(message = 'The connection needs to be reconnected.') {
    super(message);
    this.name = 'ReconnectNeededError';
  }
}
