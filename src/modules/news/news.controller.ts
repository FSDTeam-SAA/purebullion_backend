import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { NewsService } from './news.service';
import { GetNewsQueryDto } from './dto/news.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { Public } from '../../common/decorators/public.decorator';

@Controller(['news', 'news-research'])
@UseGuards(JwtAuthGuard)
export class NewsController {
  constructor(private readonly newsService: NewsService) {}

  // Live company news. Supports ?search=... & ?symbol=... & ?page=1 & ?limit=9
  @Public()
  @Get()
  getNews(@Query() query: GetNewsQueryDto): Promise<any> {
    return this.newsService.getNews(query);
  }
}
