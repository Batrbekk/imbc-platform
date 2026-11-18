import {
  type CanActivate,
  Controller,
  type ExecutionContext,
  HttpCode,
  Injectable,
  Param,
  Post,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import type { Request } from "express";
import { auditIp } from "../../common/audit-ip.js";
import { ProblemException } from "../../common/problem.js";
import type { AuthContext } from "../auth/auth.types.js";
import { Auth, Can } from "../auth/guards.js";
import { acceptUpload, uploadInterceptor } from "../files/upload.js";
import { VisitUploadService } from "./visit-upload.service.js";
@Injectable()
export class VisitUploadGuard implements CanActivate {
  constructor(private readonly uploads: VisitUploadService) {}
  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<Request>();
    if (!req.auth)
      throw new ProblemException(401, "unauthenticated", "Требуется вход");
    await this.uploads.authorize(
      req.auth.user,
      String(req.params.profileId),
      auditIp(req),
    );
    return true;
  }
}
@Controller("v1/profiles/:profileId/operator-visits/files")
export class VisitUploadController {
  constructor(private readonly uploads: VisitUploadService) {}
  @Post()
  @HttpCode(201)
  @Can("operator_marks.write")
  @UseGuards(VisitUploadGuard)
  @UseInterceptors(uploadInterceptor())
  upload(
    @Auth() a: AuthContext,
    @Param("profileId") p: string,
    @UploadedFile() f: Express.Multer.File | undefined,
    @Req() r: Request,
  ) {
    return acceptUpload(f).then((upload) =>
      this.uploads.upload(a.user, p, upload, auditIp(r)),
    );
  }
}
