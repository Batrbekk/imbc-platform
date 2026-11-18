import {Controller,Get,Post,Delete,Body,Param,Query,Req,Headers} from '@nestjs/common';
import type {Request} from 'express';
import {Auth,Can} from '../auth/guards.js';
import type {AuthContext} from '../auth/auth.types.js';
import {auditIp} from '../../common/audit-ip.js';
import {OperatorNotesService} from './operator-notes.service.js';
@Controller('v1/profiles/:profileId/operator-notes')
export class OperatorNotesController{
 constructor(private readonly notes:OperatorNotesService){}
 @Get() @Can('operator_notes.read') list(@Auth() a:AuthContext,@Param('profileId') p:string,@Query() q:unknown,@Req() r:Request){return this.notes.list(a.user,p,q,auditIp(r));}
 @Post() @Can('operator_notes.write') create(@Auth() a:AuthContext,@Param('profileId') p:string,@Body() b:unknown,@Headers('idempotency-key') k:unknown,@Req() r:Request){return this.notes.create(a.user,p,b,k,auditIp(r));}
 @Get(':noteId') @Can('operator_notes.read') read(@Auth() a:AuthContext,@Param('profileId') p:string,@Param('noteId') id:string,@Req() r:Request){return this.notes.read(a.user,p,id,auditIp(r));}
 @Delete(':noteId') @Can('operator_notes.write') delete(@Auth() a:AuthContext,@Param('profileId') p:string,@Param('noteId') id:string,@Body() b:unknown,@Headers('idempotency-key') k:unknown,@Req() r:Request){return this.notes.delete(a.user,p,id,b,k,auditIp(r));}
 @Get(':noteId/history') @Can('operator_notes.read') history(@Auth() a:AuthContext,@Param('profileId') p:string,@Param('noteId') id:string,@Query() q:unknown,@Req() r:Request){return this.notes.history(a.user,p,id,q,auditIp(r));}
}
