import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { StockScannerController } from './stock-scanner.controller';
import { StockScannerService } from './stock-scanner.service';
import { SignalEngineService } from './signal-engine.service';
import { AdminSignalEngineController } from './admin-signal-engine.controller';
import { MarketDataModule } from '../market-data/market-data.module';
import { SignalsModule } from '../signals/signals.module';
import { Signal, SignalSchema } from '../signals/schemas/signal.schema';
import { AuthModule } from '../auth/auth.module';
import { ScannerPreset, ScannerPresetSchema } from './schemas/scanner-preset.schema';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: ScannerPreset.name, schema: ScannerPresetSchema },
      { name: Signal.name, schema: SignalSchema },
    ]),
    MarketDataModule,
    SignalsModule,
    AuthModule,
  ],
  controllers: [StockScannerController, AdminSignalEngineController],
  providers: [StockScannerService, SignalEngineService],
  exports: [StockScannerService],
})
export class StockScannerModule {}
