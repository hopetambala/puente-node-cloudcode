jest.mock('axios', () => ({ default: { post: jest.fn() } }));

const axios = require('axios').default;
const TextEmailMessaging = require('../../cloud/src/services/messaging/text-email');

const emailParams = {
  runMessaging: true,
  path: 'email',
  data: { emailSubject: 'Subject', type: 'passwordReset' },
};
const recipient = { objectId: 'token', firstname: 'Ana', email: 'ana@example.org' };

describe('TextEmailMessaging.sendMessage', () => {
  beforeEach(() => axios.post.mockReset());

  it('resolves with the response when the email is accepted', async () => {
    axios.post.mockResolvedValue({ status: 200 });

    await expect(TextEmailMessaging.sendMessage(emailParams, recipient))
      .resolves.toEqual({ status: 200 });
  });

  // A failed send used to resolve with the error object, so every caller
  // treated it as sent.
  it('rejects when the email cannot be sent', async () => {
    axios.post.mockRejectedValue(new Error('getaddrinfo ENOTFOUND'));

    await expect(TextEmailMessaging.sendMessage(emailParams, recipient))
      .rejects.toThrow(/ENOTFOUND/);
  });

  it('sends nothing, and resolves null, when messaging is off', async () => {
    await expect(TextEmailMessaging.sendMessage({ ...emailParams, runMessaging: false }, recipient))
      .resolves.toBeNull();
    expect(axios.post).not.toHaveBeenCalled();
  });
});
