import { Controller, Get, Headers, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { ImportQuerySchema, INTERCHANGE_FORMATS, type ImportReportView } from '@rm/domain';
import { AccessService } from '../access/access.service';
import { User, type CurrentUser } from '../auth/auth.guard';
import { parseBody } from '../common/errors';
import { fileBody } from '../common/app-setup';
import { InterchangeService, type ExportedFile } from './interchange.service';

const ExportQuery = z.object({ format: z.enum(INTERCHANGE_FORMATS).default('reqif'), variant: z.string().uuid().optional() }).strict();

function send(res: Response, f: ExportedFile): void {
  res.setHeader('Content-Type', f.contentType);
  res.setHeader('Content-Disposition', `attachment; filename="${f.fileName.replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(f.fileName)}`);
  res.status(200).end(f.body);
}

@Controller('api/v1/projects/:projectKey')
export class InterchangeController {
  constructor(
    private readonly interchange: InterchangeService,
    private readonly access: AccessService,
  ) {}

  /** Download a document as ReqIF, ReqIFz, Word or Excel (?format=, optional ?variant=). */
  @Get('documents/:id/export')
  async export(@Param('projectKey') projectKey: string, @Param('id') id: string, @Query() query: unknown, @User() user: CurrentUser, @Res() res: Response): Promise<void> {
    const q = parseBody(ExportQuery, query);
    send(res, await this.interchange.export(await this.access.require(projectKey, user, 'project.read'), id, q.format, { variantId: q.variant }));
  }

  /** Word export into the user's own template (the body): its styles, headers, footers and page setup are kept, its body text is replaced. */
  @Post('documents/:id/export')
  async exportWithTemplate(@Param('projectKey') projectKey: string, @Param('id') id: string, @Query() query: unknown, @Req() req: Request, @User() user: CurrentUser, @Res() res: Response): Promise<void> {
    const q = parseBody(ExportQuery, query);
    send(res, await this.interchange.export(await this.access.require(projectKey, user, 'project.read'), id, q.format, { variantId: q.variant, template: fileBody(req) }));
  }

  /**
   * Import a file (the request body). The whole import succeeds or nothing
   * changes; with errors the report comes back with status 422.
   */
  @Post('import')
  async import(
    @Param('projectKey') projectKey: string,
    @Query() query: unknown,
    @Headers('x-file-name') fileName: string | undefined,
    @Req() req: Request,
    @User() user: CurrentUser,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ImportReportView> {
    const ctx = await this.access.require(projectKey, user, 'interchange.import');
    const report = await this.interchange.import({ ...ctx, actorId: user.id }, fileBody(req), parseBody(ImportQuerySchema, query), fileName ? decodeURIComponent(fileName) : undefined);
    res.status(report.errors.length && !report.dryRun ? 422 : 200);
    return report;
  }
}
