import { Entity, PrimaryGeneratedColumn, Column, ManyToOne, JoinColumn } from 'typeorm';
import { Empleado } from './Empleado';

/**
 * Excepción puntual, por empleado y fecha, a la regla por defecto de días
 * laborables (domingo y feriados/no laborables descansan; el resto se
 * trabaja). La marca el líder del departamento (o el admin, si no tiene
 * líder) en el calendario de equipo. Sin fila aquí, el día sigue el default;
 * con fila, `trabaja` manda sobre cualquier otra regla (feriado, domingo,
 * incluso una solicitud aprobada) — ej. alguien de PLIN que sí trabaja un
 * domingo por rotación (trabaja = true), o alguien que descansa un día de
 * semana por compensación (trabaja = false).
 */
@Entity('descanso_empleado')
export class DescansoEmpleado {
  @PrimaryGeneratedColumn()
  id!: number;

  @ManyToOne(() => Empleado)
  @JoinColumn({ name: 'empleado_id' })
  empleado!: Empleado;

  @Column({ name: 'empleado_id' })
  empleado_id!: number;

  @Column({ type: 'date' })
  fecha!: string;

  @Column({ type: 'boolean' })
  trabaja!: boolean;

  @Column({ name: 'creado_por_usuario_id', nullable: true })
  creado_por_usuario_id?: number;

  @Column({ name: 'created_at', type: 'timestamp', default: () => 'CURRENT_TIMESTAMP' })
  created_at!: Date;
}
