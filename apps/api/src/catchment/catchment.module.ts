import { Module } from "@nestjs/common";
import { CatchmentRoutingService } from "./catchment-routing.service";
import { CatchmentGeometryModule } from "./catchment-geometry.module";

@Module({
  imports: [CatchmentGeometryModule],
  providers: [CatchmentRoutingService],
  exports: [CatchmentRoutingService],
})
export class CatchmentModule {}
