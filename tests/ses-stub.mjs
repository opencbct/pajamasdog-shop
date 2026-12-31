export class SendEmailCommand { constructor(input) { this.input = input; } }
export class SESv2Client {
  async send(command) {
    if (!globalThis.testSendEmail) throw new Error('No email mock installed; refusing delivery');
    return globalThis.testSendEmail(command.input);
  }
}
