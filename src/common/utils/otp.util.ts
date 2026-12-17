import { randomInt } from 'crypto';
import { OTP_LENGTH } from '../../core/constants';

export const generateOtp = (): string =>
  randomInt(10 ** (OTP_LENGTH - 1), 10 ** OTP_LENGTH).toString();
