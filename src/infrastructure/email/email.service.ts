import { Injectable, OnModuleInit, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';
import { Transporter } from 'nodemailer';

@Injectable()
export class EmailService implements OnModuleInit {
  private transporter: Transporter;
  private readonly logger = new Logger(EmailService.name);

  constructor(private readonly configService: ConfigService) {}

  onModuleInit() {
    const port = this.configService.get<number>('email.port', 587);
    this.transporter = nodemailer.createTransport({
      host: this.configService.get<string>('email.host'),
      port,
      secure: port === 465,
      auth: {
        user: this.configService.get<string>('email.address'),
        pass: this.configService.get<string>('email.pass'),
      },
    });

    // Report a wrong mail password at startup instead of on the first user request.
    this.transporter
      .verify()
      .then(() => this.logger.log('Mail server login OK'))
      .catch((error: Error) =>
        this.logger.error(
          `Mail server login failed, no email will be sent: ${error.message}`,
        ),
      );
  }

  private get sender() {
    return {
      name: 'Pure Bullion',
      address: this.configService.get<string>('email.from') ?? '',
    };
  }

  async sendOtpEmail(
    to: string,
    otp: string,
    expiresInMinutes: number,
  ): Promise<void> {
    await this.sendEmail({
      to,
      subject: 'Your Pure Bullion password reset code',
      text: `Your Pure Bullion password reset code is ${otp}. It expires in ${expiresInMinutes} minutes. If you did not request this, you can ignore this email.`,
      html: this.otpTemplate(otp, expiresInMinutes),
    });
  }

  async sendEmail(options: {
    to: string;
    subject: string;
    html: string;
    text?: string;
  }): Promise<void> {
    try {
      await this.transporter.sendMail({
        from: this.sender,
        ...options,
      });
    } catch (error) {
      this.logger.error('Failed to send email', error);
      throw error;
    }
  }

  private otpTemplate(otp: string, expiresInMinutes: number): string {
    return `
      <!DOCTYPE html><html><head><meta charset="UTF-8"/>
      <style>
        body{font-family:Arial,sans-serif;background:#f4f4f4;margin:0;padding:0;color:#131722}
        .container{max-width:600px;margin:40px auto;background:#fff;border-radius:8px;overflow:hidden}
        .header{background:#131722;padding:24px;text-align:center}
        .header h1{color:#e5b958;margin:0;font-size:24px}
        .body{padding:32px;text-align:center}
        .otp{font-size:40px;font-weight:bold;color:#131722;letter-spacing:8px;margin:24px 0}
        .footer{text-align:center;padding:16px;font-size:12px;color:#6b7280}
      </style></head>
      <body><div class="container">
        <div class="header"><h1>PURE BULLION</h1></div>
        <div class="body">
          <p>Use this code to reset your password:</p>
          <div class="otp">${otp}</div>
          <p>This code expires in <strong>${expiresInMinutes} minutes</strong>.</p>
          <p>If you did not request this, please ignore this email.</p>
        </div>
        <div class="footer">© ${new Date().getFullYear()} Pure Bullion. All rights reserved.</div>
      </div></body></html>`;
  }
}
