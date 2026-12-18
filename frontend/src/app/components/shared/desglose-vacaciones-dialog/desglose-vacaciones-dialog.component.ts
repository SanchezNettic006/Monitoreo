import { Component, Inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { MatDialogModule, MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { SaldoVacaciones } from '../../../services/solicitud.service';

/**
 * Desglose del saldo de vacaciones por período (saldo de períodos ya
 * cerrados vs. lo acumulado del período actual), igual a como RRHH lo lleva
 * a mano en su Excel por período de aniversario — útil cuando el total no
 * cuadra a primera vista con lo que ellos tienen registrado.
 */
@Component({
  selector: 'app-desglose-vacaciones-dialog',
  standalone: true,
  imports: [CommonModule, MatDialogModule, MatButtonModule],
  template: `
    <div class="dialog-container">
      <mat-dialog-content>
        <h2>Desglose de vacaciones — {{ data.nombre }}</h2>

        <div class="resumen-total">
          <span class="valor">{{ data.saldo.diasDisponibles }}</span>
          <span class="label">días disponibles de {{ data.saldo.cupoAnual }} al año</span>
        </div>

        <div class="bloque">
          <div class="bloque-titulo">Saldo de períodos anteriores (ya cerrados)</div>
          <div class="bloque-valor">{{ data.saldo.saldoPeriodoAnterior }} días</div>
        </div>

        <div class="bloque">
          <div class="bloque-titulo">Período actual (desde {{ data.saldo.fechaInicioPeriodoActual | date: 'dd/MM/yyyy' }})</div>
          <div class="bloque-valor">{{ data.saldo.acumuladoPeriodoActual }} días acumulados</div>
        </div>

        <p class="nota">
          Los días de solicitudes aprobadas se restan primero del saldo de períodos anteriores, y solo si no
          alcanza, del período actual — igual que lo hace RRHH a mano.
        </p>
      </mat-dialog-content>

      <mat-dialog-actions align="end">
        <button mat-button (click)="dialogRef.close()">Cerrar</button>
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
      h2 {
        margin: 0 0 16px;
        font-size: 18px;
        font-weight: 600;
      }
      .resumen-total {
        display: flex;
        align-items: baseline;
        gap: 8px;
        background: #f0f7e8;
        border-radius: 6px;
        padding: 12px 16px;
        margin-bottom: 16px;

        .valor {
          font-size: 28px;
          font-weight: 700;
          color: #2b8a3e;
        }
        .label {
          font-size: 13px;
          color: #555;
        }
      }
      .bloque {
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: 10px 0;
        border-bottom: 1px solid #eee;

        .bloque-titulo {
          font-size: 13px;
          color: #555;
        }
        .bloque-valor {
          font-size: 15px;
          font-weight: 600;
          color: #333;
        }
      }
      .nota {
        margin: 16px 0 0;
        font-size: 12px;
        color: #888;
        line-height: 1.5;
      }
      mat-dialog-actions {
        padding: 16px 0 0 0;
        border-top: 1px solid #e0e0e0;
        margin-top: 16px;
      }
    `,
  ],
})
export class DesgloseVacacionesDialogComponent {
  constructor(
    public dialogRef: MatDialogRef<DesgloseVacacionesDialogComponent>,
    @Inject(MAT_DIALOG_DATA) public data: { nombre: string; saldo: SaldoVacaciones },
  ) {}
}
