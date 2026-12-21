import { Module } from '@nestjs/common';
import { GatewayModule } from '../gateway/gateway.module';
import { MeterModule } from '../meter/meter.module';
import { ExaSearch } from './exa-search';
import { WebSearchController } from './web-search.controller';
import { WebSearchService } from './web-search.service';

@Module({
  imports: [GatewayModule, MeterModule],
  controllers: [WebSearchController],
  providers: [ExaSearch, WebSearchService],
})
export class WebSearchModule {}
