import {
  IsEmail,
  IsNotEmpty,
  IsString,
  MinLength,
  IsNumberString,
  Length,
} from 'class-validator';
import { Transform } from 'class-transformer';

/** Emails are stored trimmed and lowercase, so match them the same way. */
const NormalizeEmail = () =>
  Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  );

/**
 * Auth DTOs
 * ─────────────────────────────────────────────────────────
 * Replaces the inline DTO interfaces in auth.service.ts.
 * With NestJS + class-validator, these are automatically
 * validated by the global ValidationPipe in main.ts.
 */

export class RegisterDto {
  @IsString()
  @IsNotEmpty()
  name: string;

  @NormalizeEmail()
  @IsEmail()
  @IsNotEmpty()
  email: string;

  @IsString()
  @MinLength(6)
  password: string;
}

export class LoginDto {
  @NormalizeEmail()
  @IsEmail()
  @IsNotEmpty()
  email: string;

  @IsString()
  @IsNotEmpty()
  password: string;
}

export class RefreshTokenDto {
  @IsString()
  @IsNotEmpty()
  refreshToken: string;
}

export class ForgetPasswordDto {
  @NormalizeEmail()
  @IsEmail()
  @IsNotEmpty()
  email: string;
}

export class VerifyCodeDto {
  @NormalizeEmail()
  @IsEmail()
  @IsNotEmpty()
  email: string;

  @IsNumberString()
  @Length(6, 6)
  otp: string;
}

export class ResetPasswordDto {
  @NormalizeEmail()
  @IsEmail()
  @IsNotEmpty()
  email: string;

  @IsString()
  @MinLength(6)
  newPassword: string;
}

export class ChangePasswordDto {
  @IsString()
  @IsNotEmpty()
  oldPassword: string;

  @IsString()
  @MinLength(6)
  newPassword: string;
}
