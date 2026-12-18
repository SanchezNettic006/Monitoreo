import { Component, Inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { MatDialogModule, MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatDialog } from '@angular/material/dialog';
import { SolicitudService, Solicitud } from '../../../services/solicitud.service';
import { TipoTramitePipe } from '../../../pipes/tipo-tramite.pipe';
import { DesgloseVacacionesDialogComponent } from '../../shared/desglose-vacaciones-dialog/desglose-vacaciones-dialog.component';
import { environment } from '../../../../environments/environment';

/**
 * Detalle de una solicitud: info completa, el comprobante que subió el
 * colaborador (si hay), y, para cualquier solicitud ya aprobada, el documento
 * que sube/reemplaza RRHH (distinto del comprobante del colaborador).
 */
@Component({
  selector: 'app-detalle-solicitud-dialog',
  standalone: true,
  imports: [CommonModule, MatDialogModule, MatButtonModule, MatIconModule, MatSnackBarModule, MatProgressSpinnerModule, TipoTramitePipe],
  template: `
    <div class="dialog-container">
      <mat-dialog-content>
        <div class="dialog-header">
          <mat-icon class="header-icon">description</mat-icon>
          <h2>Detalle de la solicitud</h2>
        </div>

        <div class="solicitud-info">
          <p><strong>Empleado:</strong> {{ solicitud.empleado?.nombre }} {{ solicitud.empleado?.apellido }}</p>
          <p *ngIf="solicitud.empleado?.departamento"><strong>Departamento:</strong> {{ solicitud.empleado?.departamento?.nombre }}</p>
          <p><strong>Tipo:</strong> {{ solicitud.tipo | tipoTramite }}</p>
          <p><strong>Estado:</strong> {{ estadoLabel }}</p>
          <p><strong>Fecha Inicio:</strong> {{ solicitud.fecha_inicio | date: 'dd/MM/yyyy' }}</p>
          <p *ngIf="solicitud.fecha_fin"><strong>Fecha Fin:</strong> {{ solicitud.fecha_fin | date: 'dd/MM/yyyy' }}</p>
          <p><strong>Días:</strong> {{ solicitud.dias_solicitados }}</p>
          <p><strong>Motivo:</strong> {{ solicitud.motivo || '-' }}</p>
          <p *ngIf="solicitud.observacion_admin"><strong>Observación:</strong> {{ solicitud.observacion_admin }}</p>
        </div>

        <button
          type="button"
          mat-stroked-button
          *ngIf="solicitud.tipo === 'vacaciones'"
          class="ver-desglose-btn"
          (click)="verDesgloseVacaciones()"
          [disabled]="cargandoSaldo"
        >
          <mat-spinner *ngIf="cargandoSaldo" diameter="18"></mat-spinner>
          <mat-icon *ngIf="!cargandoSaldo">pie_chart</mat-icon>
          Ver desglose de vacaciones
        </button>

        <div class="adjunto-section" *ngIf="solicitud.url_foto">
          <h3>Comprobante del colaborador</h3>
          <a [href]="urlArchivo(solicitud.url_foto)" target="_blank" class="adjunto-link">
            <img *ngIf="!esPdf(solicitud.url_foto)" [src]="urlArchivo(solicitud.url_foto)" alt="Comprobante" />
            <span *ngIf="esPdf(solicitud.url_foto)" class="pdf-link"><mat-icon>picture_as_pdf</mat-icon> Ver PDF</span>
          </a>
        </div>

        <div class="adjunto-section" *ngIf="solicitud.estado === 'aprobada'">
          <h3>Documento de RRHH</h3>

          <div *ngIf="solicitud.url_boleta_vacaciones" class="boleta-actual">
            <a [href]="urlArchivo(solicitud.url_boleta_vacaciones)" target="_blank" class="adjunto-link">
              <img *ngIf="!esPdf(solicitud.url_boleta_vacaciones)" [src]="urlArchivo(solicitud.url_boleta_vacaciones)" alt="Documento" />
              <span *ngIf="esPdf(solicitud.url_boleta_vacaciones)" class="pdf-link"><mat-icon>picture_as_pdf</mat-icon> Ver PDF</span>
            </a>
          </div>
          <p *ngIf="!solicitud.url_boleta_vacaciones" class="sin-boleta">Todavía no se ha subido ningún documento.</p>

          <input type="file" #boletaInput accept="image/*,application/pdf" (change)="onBoletaSeleccionada($event)" style="display: none" />
          <button type="button" mat-stroked-button color="primary" (click)="boletaInput.click()" [disabled]="subiendo">
            <mat-spinner *ngIf="subiendo" diameter="18"></mat-spinner>
            <mat-icon *ngIf="!subiendo">upload_file</mat-icon>
            {{ solicitud.url_boleta_vacaciones ? 'Reemplazar documento' : 'Subir documento' }}
          </button>
        </div>
      </mat-dialog-content>

      <mat-dialog-actions align="end">
        <button mat-button (click)="cerrar()">Cerrar</button>
      </mat-dialog-actions>
    </div>
  `,
  styles: [
    `
      .dialog-container {
        width: 100%;
      }
      mat-dialog-content {
        padding: 20px 0;
      }
      .dialog-header {
        display: flex;
        align-items: center;
        gap: 12px;
        margin-bottom: 20px;
        padding-bottom: 16px;
        border-bottom: 2px solid #e0e0e0;

        h2 {
          margin: 0;
          font-size: 18px;
          font-weight: 600;
        }
      }
      .solicitud-info {
        background: #f5f5f5;
        padding: 12px 16px;
        border-radius: 4px;
        font-size: 14px;

        p {
          margin: 6px 0;
          line-height: 1.5;

          strong {
            color: #333;
            font-weight: 600;
          }
        }
      }
      .adjunto-section {
        margin-top: 16px;

        h3 {
          margin: 0 0 8px;
          font-size: 13px;
          font-weight: 700;
          text-transform: uppercase;
          letter-spacing: 0.5px;
          color: #555;
        }
      }
      .adjunto-link {
        display: inline-block;

        img {
          display: block;
          max-width: 200px;
          max-height: 200px;
          border-radius: 6px;
          border: 1px solid #ddd;
        }
      }
      .pdf-link {
        display: flex;
        align-items: center;
        gap: 4px;
        color: #1a5a2a;
      }
      .boleta-actual {
        margin-bottom: 10px;
      }
      .sin-boleta {
        margin: 0 0 10px;
        color: #777;
        font-size: 13px;
      }
      .ver-desglose-btn {
        margin-top: 12px;
        display: inline-flex;
        align-items: center;
        gap: 6px;
      }
      mat-dialog-actions {
        padding: 20px 0 0 0;
        border-top: 1px solid #e0e0e0;
        margin-top: 20px;
      }
    `,
  ],
})
export class DetalleSolicitudDialogComponent {
  solicitud: Solicitud;
  subiendo = false;
  cargandoSaldo = false;

  constructor(
    public dialogRef: MatDialogRef<DetalleSolicitudDialogComponent>,
    @Inject(MAT_DIALOG_DATA) public data: { solicitud: Solicitud },
    private solicitudService: SolicitudService,
    private dialog: MatDialog,
    private snackBar: MatSnackBar,
  ) {
    this.solicitud = data.solicitud;
  }

  get estadoLabel(): string {
    const labels: { [key: string]: string } = {
      pendiente: 'Pendiente',
      aprobada: 'Aprobada',
      rechazada: 'Rechazada',
      cancelada: 'Cancelada',
    };
    return labels[this.solicitud.estado] || this.solicitud.estado;
  }

  urlArchivo(rutaRelativa: string): string {
    return `${environment.apiUrl.replace('/api', '')}${rutaRelativa}`;
  }

  esPdf(ruta: string): boolean {
    return ruta.toLowerCase().endsWith('.pdf');
  }

  onBoletaSeleccionada(event: any): void {
    const archivo = event.target.files?.[0];
    if (!archivo) return;

    if (!archivo.type.startsWith('image/') && archivo.type !== 'application/pdf') {
      this.snackBar.open('Solo se permiten imágenes o PDF', 'Cerrar', { duration: 3000 });
      return;
    }

    this.subiendo = true;
    this.solicitudService.subirBoletaVacaciones(this.solicitud.id, archivo).subscribe({
      next: (solicitudActualizada) => {
        this.solicitud = solicitudActualizada;
        this.subiendo = false;
        this.snackBar.open('✅ Documento subido', 'Cerrar', { duration: 2500 });
      },
      error: (error) => {
        this.subiendo = false;
        this.snackBar.open(error.error?.mensaje || 'Error al subir el documento', 'Cerrar', { duration: 3000 });
      },
    });
  }

  verDesgloseVacaciones(): void {
    this.cargandoSaldo = true;
    this.solicitudService.obtenerSaldoVacaciones(this.solicitud.empleado_id).subscribe({
      next: (saldo) => {
        this.cargandoSaldo = false;
        this.dialog.open(DesgloseVacacionesDialogComponent, {
          data: { nombre: `${this.solicitud.empleado?.nombre} ${this.solicitud.empleado?.apellido}`, saldo },
          width: '420px',
        });
      },
      error: () => {
        this.cargandoSaldo = false;
        this.snackBar.open('Error al cargar el saldo de vacaciones', 'Cerrar', { duration: 3000 });
      },
    });
  }

  cerrar(): void {
    this.dialogRef.close(this.solicitud);
  }
}
